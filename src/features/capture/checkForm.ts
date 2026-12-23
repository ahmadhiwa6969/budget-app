import { findSimilar, guessCategory, isMove, payeeForName, postedDate, queryFor, readMessage, signedFor } from '../../domain/capture/decide';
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

/** An amount of the message in one reading, or one that the owner typed. `minor` is positive. */
export type Amount = { minor: number; currency: CaptureCurrency; index: number; reading: Reading };

/** What the owner sees chosen. Where they picked nothing, `checkDraft` fills in what follows from the rest. */
export type Draft = {
  action: CaptureAction | null;
  amount: Amount | null;
  name: NameRange | null;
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
 * an account. One that no reading gets right (`25 ألف`) is left out: the owner types it.
 */
export function amountChoices(text: string, { accounts }: Pick<CaptureContext, 'accounts'>): Amount[] {
  const all = findAmounts(text).flatMap((token, index): Amount[] => {
    if (token.alwaysAsk) return [];
    const currencies = token.currency ? [token.currency] : CAPTURE_CURRENCIES.filter((c) => accountsFor(accounts, c).length > 0);
    return currencies.flatMap((currency) =>
      (token.currency ? token.options : readAmount(token.number, currency).options).map((o) => ({ ...o, currency, index })),
    );
  });
  return all.filter((a, i) => all.findIndex((b) => isSame(b, a)) === i);
}

/** An amount that the owner typed. One that the message offers is that choice, so that its reading is taught. */
export function typedAmount(text: string, choices: Amount[], minor: number, currency: CaptureCurrency): Amount {
  const offered = choices.find((c) => isSame(c, { minor, currency }));
  if (offered) return offered;
  const tokens = findAmounts(text);
  const fits = (t: (typeof tokens)[number]) => t.currency === null || t.currency === currency;
  const unreadable = tokens.findIndex((t) => t.alwaysAsk && fits(t));
  return { minor, currency, index: unreadable >= 0 ? unreadable : tokens.findIndex(fits), reading: 'plain' };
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
    action: prefill.action,
    amount,
    name,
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

export type Notice = { similar: Similar; answer: Answer | null; row: Transaction | null };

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
  notice: Notice | null;
  /** What Save writes; null while something is missing. */
  form: CaptureForm | null;
  /** What Budget does with the next message like this, once this is saved. Null when Save teaches nothing. */
  nextTime: string | null;
};

export function checkDraft(item: CaptureItem, d: Draft, ctx: CaptureContext): CheckedDraft {
  const text = item.text ?? '';
  const { action, amount } = d;
  const written = currencyOf(text);
  const move = isMove(action);
  const currency = amount?.currency ?? written;
  const accounts = (currency ? [currency] : CAPTURE_CURRENCIES).flatMap((c) => accountsFor(ctx.accounts, c));
  const currencies = written ? [written] : CAPTURE_CURRENCIES.filter((c) => accountsFor(ctx.accounts, c).length > 0);
  const app = ctx.apps.find((a) => a.pkg === item.pkg);
  const account =
    accounts.find((a) => a.id === d.accountId) ?? (app && currency ? appAccount(app, currency, ctx.accounts).account : null);
  const others = accounts.filter((a) => a.id !== account?.id && (!account || a.currency === account.currency));
  const other = (move && others.find((a) => a.id === d.otherAccountId)) || null;
  // Money in starts empty: which category it belongs to decides what can be assigned.
  const follows = action === 'spent' || action === 'refund' ? guessCategory(payeeNamed(ctx.payees, d.payee)?.id ?? null, d.date, ctx) : null;
  const categoryId = move ? null : (d.categoryId ?? follows);

  let notice: Notice | null = null;
  if (action && action !== 'ignore' && amount && account) {
    const q = { accountId: account.id, currency: amount.currency, signedAmount: signedFor(action, amount.minor), otherAccountId: other?.id ?? null };
    const similar = findSimilar(queryFor(item, q), ctx);
    if (similar) notice = noticeFor(similar, item, account, ctx);
  }

  let form: CaptureForm | null = null;
  const isComplete = !!amount && !!account && (!move || !!other);
  if (action === 'ignore' || (action && isComplete)) {
    form = {
      action,
      amountIndex: amount?.index ?? readMessage(item, ctx).prefill.amountIndex ?? 0,
      reading: amount?.reading ?? 'plain',
      amount: amount?.minor ?? 0,
      name: move ? null : d.name,
      payeeName: move ? '' : d.payee.trim(),
      accountId: account?.id ?? '',
      otherAccountId: other?.id ?? null,
      categoryId,
      date: d.date,
    };
  }
  const nextTime = form && nextTimeOf(text, form, amount?.currency ?? 'IQD');
  return { accounts, others, currency, currencies, account, other, categoryId, notice, form, nextTime };
}

function noticeFor(similar: Similar, item: CaptureItem, account: Account, ctx: CaptureContext): Notice {
  const live = (id: string | null) => (id === null ? undefined : ctx.transactions.find((t) => t.id === id && !t.deleted));
  const app = ctx.apps.find((a) => a.pkg === item.pkg);
  const isOfApp = account.id === app?.iqdAccountId || account.id === app?.usdAccountId;
  switch (similar.kind) {
    case 'item': {
      const row = live(ctx.items.find((i) => i.id === similar.itemId)?.transactionId ?? null) ?? null;
      return { similar, row, answer: { kind: 'same', transactionId: row?.id ?? null } };
    }
    case 'transaction': {
      const row = live(similar.transactionId) ?? null;
      // A row that is only in the other account is half of this move: then this account would miss its half.
      const isHere = row !== null && (row.accountId === account.id || live(row.transferPeerId)?.accountId === account.id);
      return { similar, row, answer: isHere ? { kind: 'same', transactionId: row.id } : null };
    }
    case 'schedule': {
      const s = ctx.schedules.find((x) => x.id === similar.scheduleId);
      const isHere = s?.accountId === account.id || s?.transferAccountId === account.id;
      return { similar, row: null, answer: s?.nextDate && isHere && isOfApp ? { kind: 'bill', scheduleId: s.id, dueDate: s.nextDate } : null };
    }
    case 'other_side': {
      const row = live(similar.transactionId) ?? null;
      const theirs = row && accountsFor(ctx.accounts, account.currency as CaptureCurrency).find((a) => a.id === row.accountId);
      const isAccepted =
        !!row && !!theirs && row.kind === 'normal' && row.cleared !== 'reconciled' && isOfApp &&
        // The move is written with the amount of the message, not with one changed here.
        (item.signedAmount === null || (item.signedAmount === -row.amount && item.currency === account.currency));
      return { similar, row, answer: isAccepted ? { kind: 'move', transactionId: row.id } : null };
    }
  }
}

// ---------- What Save teaches ----------

/** What Budget will do with the next message like this; null when Save teaches nothing. */
function nextTimeOf(text: string, f: CaptureForm, currency: CaptureCurrency): string | null {
  if (!teachesWording(text, f, currency)) return null;
  if (f.action === 'ignore') return 'Budget will ignore messages like this from now on.';
  const asksAlways =
    f.action === 'money_in' ||
    f.action === 'refund' ||
    findAmounts(text)[f.amountIndex]?.alwaysAsk ||
    hasStopWord(text) ||
    (f.name !== null && f.payeeName === '');
  return asksAlways ? 'Next time, Budget will fill this in and ask you.' : 'Next time, Budget will enter messages like this for you to approve.';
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
