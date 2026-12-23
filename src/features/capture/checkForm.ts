import { findAllSimilar, guessCategory, isMove, isRepeatOfEntered, type MessageReading, payeeForName, postedDate, type Query, queryFor, readMessage, signedFor } from '../../domain/capture/decide';
import { captureTokens, findAmounts, nameText, readAmount } from '../../domain/capture/text';
import type { CaptureAction, CaptureContext, CaptureCurrency, CaptureItem, NameRange, Reading, Similar } from '../../domain/capture/types';
import { hasStopWord } from '../../domain/capture/words';
import { formatMoney } from '../../domain/money';
import type { Account, Transaction } from '../../domain/types';
import { payeeNamed } from '../transactions/useQuickAddDefaults';
import { type CaptureForm, teachesWording } from './actions';
import { accountsFor, appAccount, CAPTURE_CURRENCIES } from './appAccounts';
import { isolated } from './bidi';
import { ACTION_LABELS } from './labels';

// What the check form shows and saves, worked out from the message, the budget and what the owner changed.

/** The place of an amount that the message does not have, or has in several places. */
const NO_PLACE = -1;

/** An amount in one reading, or one that the owner typed. `minor` is positive; `index` is its place in the message, or NO_PLACE. */
export type Amount = { minor: number; currency: CaptureCurrency; index: number; reading: Reading };

/** What the owner sees chosen. Where they picked nothing, `checkDraft` fills in what follows from the rest. */
export type Draft = {
  action: CaptureAction | null;
  amount: Amount | null;
  name: NameRange | null;
  /** Chosen or cleared by the owner; otherwise it is what the message or its rule says. */
  isNameTapped: boolean;
  payee: string;
  /** Typed by the owner, so that a tap on the message no longer replaces it. */
  isPayeeTyped: boolean;
  accountId: string | null;
  otherAccountId: string | null;
  categoryId: string | null;
  date: string;
};

// ---------- Amounts ----------

const isSame = (a: Amount, b: Pick<Amount, 'minor' | 'currency'>) => a.minor === b.minor && a.currency === b.currency;

/**
 * Every amount that the message can mean, each once. An amount without a currency is offered in every currency that has
 * an account. One that no reading gets right (`25 ألف`) is left out: the owner types it. One that stands in several
 * places has none: the wrong one could be a balance, which Budget would then enter by itself next time.
 */
export function amountChoices(text: string, { accounts }: Pick<CaptureContext, 'accounts'>): Amount[] {
  const all = findAmounts(text).flatMap((token, index): Amount[] => {
    if (token.alwaysAsk) return [];
    const currencies = token.currency ? [token.currency] : CAPTURE_CURRENCIES.filter((c) => accountsFor(accounts, c).length > 0);
    return currencies.flatMap((currency) =>
      (token.currency ? token.options : readAmount(token.number, currency).options).map((o) => ({ ...o, currency, index })),
    );
  });
  return all.flatMap((a, i) => {
    if (all.findIndex((b) => isSame(b, a)) !== i) return [];
    return [all.every((b) => !isSame(b, a) || b.index === a.index) ? a : { ...a, index: NO_PLACE }];
  });
}

/**
 * An amount that the owner typed over `current`. The same one stays as it is. One that the message offers is that choice,
 * so that its reading is taught, but only at `settled`, the place that the rule or the wording points at, or when the
 * message has no other amount: elsewhere the two may be equal by chance. A tap on it is a clear choice.
 */
export function typedAmount(
  text: string,
  choices: Amount[],
  current: Amount | null,
  settled: number | null,
  minor: number,
  currency: CaptureCurrency,
): Amount {
  if (current && isSame(current, { minor, currency })) return current;
  const offered = choices.find((c) => isSame(c, { minor, currency }));
  const isIts = offered && (offered.index === settled || findAmounts(text).length === 1);
  return isIts ? offered : { minor, currency, index: NO_PLACE, reading: offered?.reading ?? 'plain' };
}

/** The currency of the message, when all its amounts have the same one. */
function currencyOf(text: string): CaptureCurrency | null {
  const [first, ...rest] = findAmounts(text).map((t) => t.currency);
  return first && rest.every((c) => c === first) ? first : null;
}

// ---------- The start ----------

/** The payee that a name in the message stands for: the one it was taught for, else the name as written. */
export function payeeOfName(text: string, name: NameRange | null, ctx: CaptureContext): string {
  if (!name) return '';
  const written = nameText(text, captureTokens(text), name);
  const id = payeeForName(written, ctx);
  return ctx.payees.find((p) => p.id === id)?.name ?? written;
}

export function startDraft(item: CaptureItem, ctx: CaptureContext): Draft {
  const text = item.text ?? '';
  const { prefill, signedAmount, currency } = readMessage(item, ctx);
  const { amountIndex: index, reading, name } = prefill;
  const token = index === null ? undefined : findAmounts(text)[index];
  let amount: Amount | null = null;
  if (index !== null && signedAmount !== null && currency !== null) amount = { minor: Math.abs(signedAmount), currency, index, reading };
  // The amount can be certain while its direction is not.
  else if (index !== null && token?.sure && token.currency && token.options.length > 0) amount = { ...token.options[0], currency: token.currency, index };
  return {
    // What may not have gone through is never one tap from being entered.
    action: hasStopWord(text) ? null : prefill.action,
    amount,
    name,
    isNameTapped: false,
    payee: name ? payeeOfName(text, name, ctx) : (ctx.payees.find((p) => p.id === prefill.payeeId)?.name ?? ''),
    isPayeeTyped: false,
    accountId: null,
    otherAccountId: prefill.otherAccountId,
    categoryId: null,
    date: postedDate(item.postedAt).date,
  };
}

// ---------- What follows from it ----------

/** What the owner can answer when the payment is there already. Each is offered only where the action accepts it. */
export type Answer =
  | { kind: 'same'; transactionId: string | null }
  | { kind: 'bill'; scheduleId: string; dueDate: string }
  | { kind: 'move'; transactionId: string };

export type Notice = {
  similar: Similar;
  /** The payment that it is about, where there is one. */
  row: Transaction | null;
  answer: Answer | null;
  /** Without an answer: what the owner can do. */
  hint: string | null;
};
/** More would leave no room for the form. */
const MAX_NOTICES = 3;

export type CheckedDraft = {
  /** The accounts that this payment can be in, and those that the money of a move can be from or to. */
  accounts: Account[];
  others: Account[];
  currency: CaptureCurrency | null;
  /** The currencies that a typed amount can be in. */
  currencies: CaptureCurrency[];
  account: Account | null;
  other: Account | null;
  categoryId: string | null;
  /** The name in the message that stands for the payee, and that Save teaches. */
  name: NameRange | null;
  /** What may already stand for this payment: all that can be answered or skipped, or else the strongest one. */
  notices: Notice[];
  /** What Save writes; null while something is missing. */
  form: CaptureForm | null;
  /** What Budget does with the next message like this, once this is saved. Null when Save teaches nothing. */
  nextTime: string | null;
};

export function checkDraft(item: CaptureItem, d: Draft, ctx: CaptureContext): CheckedDraft {
  const text = item.text ?? '';
  const { action, amount } = d;
  const written = currencyOf(text);
  const reading = readMessage(item, ctx);
  const move = isMove(action);
  const currency = amount?.currency ?? written;
  const accounts = (currency ? [currency] : CAPTURE_CURRENCIES).flatMap((c) => accountsFor(ctx.accounts, c));
  const currencies = written ? [written] : CAPTURE_CURRENCIES.filter((c) => accountsFor(ctx.accounts, c).length > 0);
  const app = ctx.apps.find((a) => a.pkg === item.pkg);
  const ownAccount = (app && currency && appAccount(app, currency, ctx.accounts).account) || null;
  const picked = ctx.accounts.find((a) => a.id === d.accountId);
  // One picked for another currency no longer counts. One that was closed or deleted since is not replaced unasked.
  const isPicked = d.accountId !== null && (!picked || !currency || picked.currency === currency);
  const account = isPicked ? (accounts.find((a) => a.id === d.accountId) ?? null) : ownAccount;
  const others = accounts.filter((a) => a.id !== account?.id && (!account || a.currency === account.currency));
  const other = (move && others.find((a) => a.id === d.otherAccountId)) || null;
  // Money in starts empty: which category it belongs to decides what can be assigned.
  const follows = action === 'spent' || action === 'refund' ? guessCategory(payeeNamed(ctx.payees, d.payee)?.id ?? null, d.date, ctx) : null;
  const live = (id: string) => ctx.categories.find((c) => c.id === id && !c.deleted)?.id ?? null;
  const categoryId = move ? null : d.categoryId === null ? follows : live(d.categoryId);

  const name = nameFor(text, d, reading, ctx);

  let notices: Notice[] = [];
  if (action && action !== 'ignore' && amount && account) {
    const read = { accountId: account.id, currency: amount.currency, signedAmount: signedFor(action, amount.minor), otherAccountId: other?.id ?? null };
    notices = noticesFor(queryFor(item, read), item, account, ctx);
  }

  let form: CaptureForm | null = null;
  const isComplete = !!amount && !!account && (!move || !!other);
  if (action === 'ignore' || (action && isComplete)) {
    form = {
      action,
      amountIndex: amount?.index ?? reading.prefill.amountIndex ?? 0,
      reading: amount?.reading ?? 'plain',
      amount: amount?.minor ?? 0,
      name: move ? null : name,
      payeeName: move ? '' : d.payee.trim(),
      accountId: account?.id ?? '',
      otherAccountId: other?.id ?? null,
      categoryId,
      date: d.date,
    };
  }
  const nextTime = form && nextTimeOf(text, form, amount?.currency ?? 'IQD', reading, ownAccount);
  return { accounts, others, currency, currencies, account, other, categoryId, name, notices, form, nextTime };
}

/** A guessed name does not stand for another payee that the owner chose: then the exact wording is taught. */
function nameFor(text: string, d: Draft, { rule }: MessageReading, ctx: CaptureContext): NameRange | null {
  const payee = d.payee.trim().toLowerCase();
  if (d.isNameTapped || rule || payee === '') return d.name;
  return payee === payeeOfName(text, d.name, ctx).trim().toLowerCase() ? d.name : null;
}

const SKIP_BILL = 'This payment is entered already. If it is this bill, skip the bill in Coming up.';

function noticesFor(q: Query, item: CaptureItem, account: Account, ctx: CaptureContext): Notice[] {
  const found = findAllSimilar(q, ctx).map((s) => noticeFor(s, item, account, q.signedAmount, ctx));
  // A move or a bill entered from this message would count a payment that is in this account already twice.
  const isRepeat = isRepeatOfEntered(q, ctx);
  const isHere = isRepeat || found.some((n) => n.similar.kind === 'transaction' && n.answer !== null);
  /** A bill that is a transfer also writes a row in the other account, which can have its side already. */
  const hasOtherSide = (scheduleId: string) => {
    const s = ctx.schedules.find((x) => x.id === scheduleId);
    const otherId = s?.accountId === account.id ? s.transferAccountId : s?.accountId;
    return found.some((n) => n.row !== null && n.row.accountId === otherId);
  };
  const all = found.map((n): Notice => {
    if (n.answer?.kind === 'move' && isRepeat) return { ...n, answer: null };
    if (n.answer?.kind === 'bill' && (isHere || hasOtherSide(n.answer.scheduleId))) return { ...n, answer: null, hint: SKIP_BILL };
    return n;
  });
  // Those that say something to do. The strongest one is always among them.
  const useful = all.filter((n) => n.answer || n.hint === SKIP_BILL);
  const kept = useful.some((n) => n.answer) ? useful : [...new Set([...all.slice(0, 1), ...useful])];
  // One of each kind first, so that many equal payments do not crowd out another answer.
  const isFirst = (n: Notice) => kept.find((m) => m.similar.kind === n.similar.kind) === n;
  const shown = [...kept.filter(isFirst), ...kept.filter((n) => !isFirst(n))].slice(0, MAX_NOTICES);
  return kept.filter((n) => shown.includes(n));
}

function noticeFor(similar: Similar, item: CaptureItem, account: Account, signedAmount: number, ctx: CaptureContext): Notice {
  const live = (id: string | null) => (id === null ? undefined : ctx.transactions.find((t) => t.id === id && !t.deleted));
  const app = ctx.apps.find((a) => a.pkg === item.pkg);
  const isOfApp = account.id === app?.iqdAccountId || account.id === app?.usdAccountId;
  const notice = (row: Transaction | null, answer: Answer | null, hint: string): Notice => ({ similar, row, answer, hint: answer ? null : hint });
  /** The other account has its side already, so only this account's side may be added. */
  const sameMoney = (row: Transaction | null) => {
    const there = ctx.accounts.find((a) => a.id === row?.accountId)?.name ?? 'another account';
    const action = ACTION_LABELS[signedAmount < 0 ? 'spent' : 'money_in'];
    return `It is already in ${isolated(there)}. If this is the same money, choose ${action} and save, so that it is not counted there twice.`;
  };
  switch (similar.kind) {
    case 'item': {
      const row = live(ctx.items.find((i) => i.id === similar.itemId)?.transactionId ?? null) ?? null;
      return notice(row, { kind: 'same', transactionId: row?.id ?? null }, '');
    }
    case 'transaction': {
      const row = live(similar.transactionId) ?? null;
      // A row that is only in the other account is half of this move: then this account would miss its half.
      const isHere = row !== null && (row.accountId === account.id || live(row.transferPeerId)?.accountId === account.id);
      return notice(row, isHere ? { kind: 'same', transactionId: row.id } : null, sameMoney(row));
    }
    case 'schedule': {
      const s = ctx.schedules.find((x) => x.id === similar.scheduleId);
      const isHere = s?.accountId === account.id || s?.transferAccountId === account.id;
      const answer: Answer | null = s?.nextDate && isHere && isOfApp ? { kind: 'bill', scheduleId: s.id, dueDate: s.nextDate } : null;
      return notice(null, answer, 'If it is this bill, save this and skip the bill in Coming up.');
    }
    case 'other_side': {
      const row = live(similar.transactionId) ?? null;
      const theirs = row && accountsFor(ctx.accounts, account.currency as CaptureCurrency).find((a) => a.id === row.accountId);
      const isAccepted =
        !!row && !!theirs && row.kind === 'normal' && row.cleared !== 'reconciled' && isOfApp &&
        // The move is written with the amount of the message, not with one changed here.
        (item.signedAmount === null || (item.signedAmount === -row.amount && item.currency === account.currency));
      return notice(row, isAccepted ? { kind: 'move', transactionId: row.id } : null, sameMoney(row));
    }
  }
}

// ---------- What Save teaches ----------

/**
 * What Budget will do with the next message like this. `ownAccount` is the one that the app was given for this currency:
 * the next payment goes there. Null when Save teaches nothing and an earlier rule still stands.
 */
function nextTimeOf(text: string, f: CaptureForm, currency: CaptureCurrency, { rule }: MessageReading, ownAccount: Account | null): string | null {
  if (!teachesWording(text, f, currency)) return rule || text === '' ? null : 'Next time, Budget will ask about messages like this again.';
  if (f.action === 'ignore') return 'Budget will ignore messages like this from now on.';
  const asksAlways =
    f.action === 'money_in' ||
    f.action === 'refund' ||
    hasStopWord(text) ||
    (f.name !== null && f.payeeName === '') ||
    !ownAccount ||
    f.otherAccountId === ownAccount.id;
  if (asksAlways) return 'Next time, Budget will fill this in and ask you.';
  const where = ownAccount.id === f.accountId ? '' : ` in ${isolated(ownAccount.name)}`;
  return `Next time, Budget will enter messages like this${where} for you to approve.`;
}

// ---------- What Save does ----------

/** What Save enters, in one line; null while something is missing and for "Not a payment". */
export function summaryOf({ form, account, other, currency }: CheckedDraft): string | null {
  if (!form || form.action === 'ignore' || !account || !currency) return null;
  const { action, amount } = form;
  const money = (minor: number) => formatMoney(minor, currency, { withCode: true });
  if (!isMove(action)) return `${ACTION_LABELS[action]} · ${money(signedFor(action, amount))} · ${isolated(account.name)}`;
  const [from, to] = action === 'move_out' ? [account, other!] : [other!, account];
  return `${money(amount)} from ${isolated(from.name)} to ${isolated(to.name)}`;
}
