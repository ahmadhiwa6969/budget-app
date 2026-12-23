import { shiftDays } from '../schedule';
import type { Account, Transaction } from '../types';
import { APP_PARSERS } from './parsers';
import { captureTokens, findAmounts, matchShape, nameKey, nameText, readAmount } from './text';
import type {
  AmountToken,
  CaptureAction,
  CaptureContext,
  CaptureCurrency,
  CaptureItem,
  CaptureRule,
  CheckReason,
  DamagedRule,
  Decision,
  Guess,
  NameRange,
  Prefill,
  Reading,
  Similar,
} from './types';
import { guessMessage, hasStopWord } from './words';

const MINUTE_MS = 60_000;
const DAY_MS = 86_400_000;
const REPEAT_WINDOW_MS = 10 * MINUTE_MS;
const MOVE_WINDOW_MS = 60 * MINUTE_MS;
const DUPLICATE_DAYS = 1;
const SCHEDULE_DAYS = 3;
const HISTORY_DAYS = 180;
const HISTORY_MIN_ROWS = 2;
const DUPLICATES_SHOWN_MS = 90 * DAY_MS;

const pad2 = (n: number) => String(n).padStart(2, '0');

/** Date and time in the phone's time zone. */
export function postedDate(ms: number): { date: string; time: string } {
  const d = new Date(ms);
  return {
    date: `${d.getFullYear()}-${pad2(d.getMonth() + 1)}-${pad2(d.getDate())}`,
    time: `${pad2(d.getHours())}:${pad2(d.getMinutes())}`,
  };
}

const isWithinDays = (a: string, b: string, days: number) => a >= shiftDays(b, -days) && a <= shiftDays(b, days);
/** A scheduled payment is often made some days early or late. */
const windowFor = (t: Transaction) => (t.scheduleId === null ? DUPLICATE_DAYS : SCHEDULE_DAYS);

// ---------- Accounts, payees, categories ----------

/** The account, if a captured amount in `currency` can go there. "I owe" accounts are off budget. */
function usableAccount(id: string | null, currency: CaptureCurrency | null, ctx: CaptureContext): Account | null {
  const account = ctx.accounts.find((a) => a.id === id);
  return account && !account.deleted && !account.closed && account.type !== 'liability' && account.currency === currency ? account : null;
}

function appAccount(pkg: string, currency: CaptureCurrency | null, ctx: CaptureContext): Account | null {
  const app = ctx.apps.find((a) => a.pkg === pkg);
  if (!app || currency === null) return null;
  return usableAccount(currency === 'IQD' ? app.iqdAccountId : app.usdAccountId, currency, ctx);
}

const livePayeeId = (id: string | null, ctx: CaptureContext) => ctx.payees.find((p) => p.id === id && !p.deleted)?.id ?? null;

/** The payee a name was taught for, else the payee with that very name. */
export function payeeForName(name: string, ctx: CaptureContext): string | null {
  const key = nameKey(name);
  if (key === '') return null;
  const taught = livePayeeId(ctx.names.find((n) => n.key === key)?.payeeId ?? null, ctx);
  return taught ?? ctx.payees.find((p) => !p.deleted && nameKey(p.name) === key)?.id ?? null;
}

/**
 * The payee's default category, else the one that leads their spending of the last 180 days. Null when two lead, or
 * when the leader is hidden, deleted or a system category.
 */
export function guessCategory(payeeId: string | null, date: string, ctx: CaptureContext): string | null {
  const payee = ctx.payees.find((p) => p.id === payeeId && !p.deleted);
  if (!payee) return null;
  const usable = (id: string | null) =>
    ctx.categories.find((c) => c.id === id && !c.deleted && !c.hidden && c.systemKey === null)?.id ?? null;
  const byDefault = usable(payee.defaultCategoryId);
  if (byDefault) return byDefault;

  const since = shiftDays(date, -HISTORY_DAYS);
  const counts = new Map<string, number>();
  for (const t of ctx.transactions) {
    if (t.deleted || t.payeeId !== payee.id || t.kind !== 'normal' || t.amount >= 0 || t.date < since || t.date > date) continue;
    if (t.categoryId !== null) counts.set(t.categoryId, (counts.get(t.categoryId) ?? 0) + 1);
  }
  const [first, second] = [...counts].sort((a, b) => b[1] - a[1]);
  if (!first || first[1] < HISTORY_MIN_ROWS || first[1] === second?.[1]) return null;
  return usable(first[0]);
}

// ---------- The same payment, seen another way ----------

export type Query = {
  itemId: string;
  pkg: string;
  postedAt: number;
  accountId: string;
  currency: CaptureCurrency;
  signedAmount: number;
  /** For a move. It writes a row in this account too, so that account is checked as well. */
  otherAccountId?: string | null;
};

/** The question whether a message, read like this, was entered already. */
export const queryFor = (
  { id, pkg, postedAt }: CaptureItem,
  read: Pick<Query, 'accountId' | 'currency' | 'signedAmount' | 'otherAccountId'>,
): Query => ({ itemId: id, pkg, postedAt, ...read });

/** Whether an item stands for this row: it wrote the row or the other leg of its transfer, or was matched to it. */
const isLinked = (i: CaptureItem, t: Transaction) =>
  i.transactionId !== null && (i.transactionId === t.id || i.transactionId === t.transferPeerId);

/** Whether the item itself wrote the row that it names. */
const isEntered = (i: CaptureItem) => i.transactionId !== null && (i.status === 'entered' || i.status === 'saved');

const liveRow = (id: string | null, ctx: Pick<CaptureContext, 'transactions'>) => ctx.transactions.find((t) => t.id === id && !t.deleted);

/** The nearest in time of the things found; the first one of two that are as near. */
function nearest<T>(found: { postedAt: number; value: T }[], postedAt: number): T | null {
  const distance = (f: { postedAt: number }) => Math.abs(f.postedAt - postedAt);
  return found.reduce<{ postedAt: number; value: T } | null>((best, f) => (best && distance(best) <= distance(f) ? best : f), null)?.value ?? null;
}

type EnteredRow = { postedAt: number; row: Transaction; peer: Transaction | undefined };

/** The rows that messages of other apps entered at most 60 minutes away, with the other leg of a transfer. */
function rowsOfOtherApps(q: Query, ctx: CaptureContext): EnteredRow[] {
  const items = ctx.items.filter(
    (i) => i.id !== q.itemId && i.pkg !== q.pkg && isEntered(i) && Math.abs(i.postedAt - q.postedAt) <= MOVE_WINDOW_MS,
  );
  if (items.length === 0) return [];
  // One pass over the ledger, however many messages lie close together.
  const ids = new Set(items.map((i) => i.transactionId));
  const byId = new Map<string | null, Transaction>();
  for (const t of ctx.transactions) if (!t.deleted && (ids.has(t.id) || ids.has(t.transferPeerId))) byId.set(t.id, t);
  return items.flatMap(({ postedAt, transactionId }) => {
    const row = byId.get(transactionId);
    return row ? [{ postedAt, row, peer: byId.get(row.transferPeerId) }] : [];
  });
}

/**
 * The leg in this account of a move that the other app's message entered. Not when another message was matched to it,
 * or when a message of this app stands for either leg: then this message is another move.
 */
function enteredLeg(q: Query, rows: EnteredRow[], ctx: CaptureContext): string | null {
  const legs = rows.flatMap(({ postedAt, row, peer }) => {
    if (row.kind !== 'transfer' || row.accountId !== q.otherAccountId) return [];
    if (peer?.accountId !== q.accountId || peer.amount !== q.signedAmount) return [];
    const isTaken = ctx.items.some((i) => i.id !== q.itemId && (i.transactionId === peer.id || (i.pkg === q.pkg && isLinked(i, peer))));
    return isTaken ? [] : [{ postedAt, value: peer.id }];
  });
  return nearest(legs, q.postedAt);
}

/** The plain payments from other apps' messages that may be the other half of a move, the nearest in time first. */
function otherSides(q: Query, rows: EnteredRow[], ctx: CaptureContext): Similar[] {
  const plain = rows.filter(
    ({ row }) =>
      row.kind === 'normal' &&
      row.accountId !== q.accountId &&
      row.amount === -q.signedAmount &&
      ctx.accounts.find((a) => a.id === row.accountId)?.currency === q.currency,
  );
  const distance = (r: EnteredRow) => Math.abs(r.postedAt - q.postedAt);
  return plain.sort((a, b) => distance(a) - distance(b)).map(({ row }) => ({ kind: 'other_side', transactionId: row.id }));
}

type Repeat = Pick<Query, 'itemId' | 'pkg' | 'postedAt' | 'currency' | 'signedAmount'>;

/** The messages of the same app with the same amount: updates of one payment, or a second equal payment. */
function repeatsOf(q: Repeat, ctx: Pick<CaptureContext, 'items' | 'transactions' | 'accounts'>): CaptureItem[] {
  return ctx.items.filter((i) => {
    // An update of a payment without a row keeps its amount; "Not a payment" and "Remove" leave none.
    const isIgnored = i.status === 'done' && i.transactionId === null && i.signedAmount === null;
    if (i.id === q.itemId || i.pkg !== q.pkg || isIgnored || Math.abs(i.postedAt - q.postedAt) > REPEAT_WINDOW_MS) return false;
    if (i.signedAmount !== null) return i.signedAmount === q.signedAmount && i.currency === q.currency;
    // An item that was matched to a row may have no amount of its own.
    const row = liveRow(i.transactionId, ctx);
    return row?.amount === q.signedAmount && ctx.accounts.find((a) => a.id === row.accountId)?.currency === q.currency;
  });
}

/** The nearest of them. */
function sameAgain(q: Repeat, ctx: Pick<CaptureContext, 'items' | 'transactions' | 'accounts'>): Similar | null {
  const itemId = nearest(repeatsOf(q, ctx).map((i) => ({ postedAt: i.postedAt, value: i.id })), q.postedAt);
  return itemId === null ? null : { kind: 'item', itemId };
}

/** Whether any message that this one repeats has its payment in this account already, also when a nearer one has none. */
export const isRepeatOfEntered = (q: Query, ctx: CaptureContext): boolean =>
  repeatsOf(q, ctx).some((i) => {
    const row = liveRow(i.transactionId, ctx);
    return row !== undefined && [row, liveRow(row.transferPeerId, ctx)].some((r) => r?.accountId === q.accountId);
  });

/** The live row of the message that this one repeats, or null. */
export function repeatedRow(item: CaptureItem, ctx: Pick<CaptureContext, 'items' | 'transactions' | 'accounts'>): Transaction | null {
  const { id, pkg, postedAt, currency, signedAmount } = item;
  if (currency === null || signedAmount === null) return null;
  const same = sameAgain({ itemId: id, pkg, postedAt, currency, signedAmount }, ctx);
  const repeated = same?.kind === 'item' ? ctx.items.find((i) => i.id === same.itemId) : undefined;
  return liveRow(repeated?.transactionId ?? null, ctx) ?? null;
}

/**
 * The rows of the same account and amount about the same day. Rows of the same app's other messages do not count: two
 * equal payments hours apart are two payments. Rows of another app do, because both apps can report one move.
 */
function sameRows(q: Query, ctx: CaptureContext): Transaction[] {
  const { date } = postedDate(q.postedAt);
  return ctx.transactions.filter(
    (t) =>
      !t.deleted &&
      t.accountId === q.accountId &&
      t.amount === q.signedAmount &&
      isWithinDays(t.date, date, windowFor(t)) &&
      t.id !== q.itemId &&
      t.transferPeerId !== q.itemId &&
      !ctx.items.some((i) => i.id !== q.itemId && i.pkg === q.pkg && isLinked(i, t)),
  );
}

function sameSchedules(q: Query, ctx: CaptureContext): Similar[] {
  const { date } = postedDate(q.postedAt);
  const schedules = ctx.schedules.filter(
    (s) =>
      !s.deleted &&
      s.nextDate !== null &&
      isWithinDays(s.nextDate, date, SCHEDULE_DAYS) &&
      // A scheduled transfer also has a side in the other account.
      ((s.accountId === q.accountId && s.amount === q.signedAmount) ||
        (s.transferAccountId === q.accountId && s.amount === -q.signedAmount)),
  );
  return schedules.map((s) => ({ kind: 'schedule', scheduleId: s.id }));
}

/** A move as the other account sees it. */
const fromOtherAccount = (q: Query): Query | null =>
  q.otherAccountId ? { ...q, accountId: q.otherAccountId, otherAccountId: q.accountId, signedAmount: -q.signedAmount } : null;

/**
 * Everything that may already stand for this payment, each once, in the order in which `decide` ranks its reasons: a
 * repeat, a payment that is there already, the other half of a move, a bill. Within a kind, this account comes first.
 */
function similarTo(q: Query, rows: EnteredRow[], ctx: CaptureContext): Similar[] {
  const mirrored = fromOtherAccount(q);
  const again = sameAgain(q, ctx);
  const own = sameRows(q, ctx);
  const theirs = mirrored ? sameRows(mirrored, ctx) : [];
  const asTransaction = ({ id }: Transaction): Similar => ({ kind: 'transaction', transactionId: id });
  const found: Similar[] = [
    ...(again ? [again] : []),
    ...own.map(asTransaction),
    // A plain row there is half of this move. A transfer or a split cannot be turned into it.
    ...theirs.filter((t) => t.kind !== 'normal').map(asTransaction),
    ...otherSides(q, rows, ctx),
    ...theirs.filter((t) => t.kind === 'normal').map((t): Similar => ({ kind: 'other_side', transactionId: t.id })),
    ...sameSchedules(q, ctx),
    ...(mirrored ? sameSchedules(mirrored, ctx) : []),
  ];
  const seen = new Set<string>();
  return found.filter((f) => {
    const key = f.kind === 'item' ? f.itemId : f.kind === 'schedule' ? f.scheduleId : f.transactionId;
    return !seen.has(key) && seen.add(key);
  });
}

/** What may already stand for this payment, so that it is not entered twice; the strongest first. */
export const findAllSimilar = (q: Query, ctx: CaptureContext): Similar[] => similarTo(q, rowsOfOtherApps(q, ctx), ctx);

export type PossibleDuplicate = { itemId: string; captured: Transaction; other: Transaction };

/**
 * Captured rows of the last 90 days beside a row that came another way (typed, scheduled, imported) with the same
 * account and amount about the same day. Either leg of a captured move counts. A message, and a payment that came another
 * way, is in one pair at most, the nearest dates first.
 */
export function possibleDuplicates(items: CaptureItem[], transactions: Transaction[], now: number): PossibleDuplicate[] {
  const live = transactions.filter((t) => !t.deleted);
  const byId = new Map(live.map((t) => [t.id, t]));
  const linked = new Set(items.flatMap((i) => (i.transactionId === null ? [] : [i.transactionId])));
  const keyOf = (t: Transaction) => `${t.accountId}|${t.amount}`;
  const others = new Map<string, Transaction[]>();
  for (const t of live) {
    if (linked.has(t.id) || (t.transferPeerId !== null && linked.has(t.transferPeerId))) continue;
    const same = others.get(keyOf(t));
    if (same) same.push(t);
    else others.set(keyOf(t), [t]);
  }

  const daysApart = (p: PossibleDuplicate) => Math.abs(Date.parse(p.captured.date) - Date.parse(p.other.date));
  const candidates = items.flatMap((i) => {
    const captured = i.transactionId === null ? undefined : byId.get(i.transactionId);
    // A row with a schedule was not written from the message: the owner said that it is that bill.
    if (!captured || !isEntered(i) || i.keepBoth || captured.scheduleId !== null || i.postedAt < now - DUPLICATES_SHOWN_MS) return [];
    const peer = captured.transferPeerId === null ? undefined : byId.get(captured.transferPeerId);
    return (peer ? [captured, peer] : [captured]).flatMap((leg) =>
      (others.get(keyOf(leg)) ?? [])
        .filter((other) => isWithinDays(other.date, leg.date, windowFor(other)))
        .map((other) => ({ itemId: i.id, captured: leg, other })),
    );
  });
  /** The same for both legs of a transfer. */
  const paymentOf = (t: Transaction) => (t.transferPeerId !== null && t.transferPeerId < t.id ? t.transferPeerId : t.id);
  const used = new Set<string>();
  return candidates
    .sort((a, b) => daysApart(a) - daysApart(b))
    .filter(({ captured, other }) => {
      if (used.has(paymentOf(captured)) || used.has(paymentOf(other))) return false;
      used.add(paymentOf(captured)).add(paymentOf(other));
      return true;
    });
}

// ---------- What a message means ----------

/** Only a rule that the owner taught sets `rule`; without it the message can only be checked. */
type Meaning = Guess & { rule: CaptureRule | null; payeeId: string | null };

/**
 * The meaning taught for this wording. Null when no rule matches, when the matching ones do not agree, or when one that
 * can no longer be read may have matched and disagreed.
 */
function taughtMeaning(item: CaptureItem, text: string, ctx: CaptureContext): Meaning | null {
  const tokens = captureTokens(text);
  if (tokens.length === 0) return null;
  const mayMatch = ({ pkg, shape }: DamagedRule) =>
    (pkg === null || pkg === item.pkg) && (shape === null || matchShape(shape, tokens) !== null);
  if (ctx.damagedRules.some(mayMatch)) return null;
  const matches = ctx.rules.flatMap((rule) => {
    const match = rule.pkg === item.pkg ? matchShape(rule.shape, tokens) : null;
    if (!match) return [];
    const payeeId = match.name ? payeeForName(nameText(text, tokens, match.name), ctx) : livePayeeId(rule.payeeId, ctx);
    return [{ rule, name: match.name, payeeId }];
  });
  if (matches.length === 0) return null;

  // A wording without a name is the more exact one, so it says who was paid.
  const exact = matches.filter((m) => m.name === null);
  const best = exact.length > 0 ? exact : matches;
  const [{ rule, name, payeeId }] = best;
  const agrees = (r: CaptureRule) =>
    r.action === rule.action &&
    // The amount of a message that is not a payment means nothing.
    (r.action === 'ignore' ||
      (r.amountIndex === rule.amountIndex &&
        r.currency === rule.currency &&
        r.reading === rule.reading &&
        (!isMove(r.action) || r.otherAccountId === rule.otherAccountId)));
  if (!matches.every((m) => agrees(m.rule))) return null;
  // With a name in it, "Not a payment" would hide this wording for every name.
  if (rule.action === 'ignore' && name !== null) return null;
  if (rule.action !== 'ignore' && best.some((m) => m.payeeId !== payeeId)) return null;
  return { rule, action: rule.action, amountIndex: rule.amountIndex, name, payeeId };
}

function guessedMeaning(item: CaptureItem, text: string, ctx: CaptureContext): Meaning {
  const guess = APP_PARSERS.find((p) => p.packages.includes(item.pkg))?.parse(text) ?? guessMessage(text);
  const payeeId = guess.name ? payeeForName(nameText(text, captureTokens(text), guess.name), ctx) : null;
  return { ...guess, rule: null, payeeId };
}

export const isMove = (action: CaptureAction | null) => action === 'move_out' || action === 'move_in';

/** The amount as the ledger has it: money that leaves the account is negative. */
export const signedFor = (action: Exclude<CaptureAction, 'ignore'>, amount: number): number =>
  action === 'spent' || action === 'move_out' ? -amount : amount;

/** The amount in minor units when it is certain, else null, and the reading to show in the form. */
function readToken(token: AmountToken | undefined, rule: CaptureRule | null): { minor: number | null; reading: Reading; currency: CaptureCurrency | null } {
  if (!token) return { minor: null, reading: rule?.reading ?? 'plain', currency: rule?.currency ?? null };
  const currency = token.currency ?? rule?.currency ?? null;
  // `25,000` alone: the owner taught the currency.
  const options = token.currency === null && currency !== null ? readAmount(token.number, currency).options : token.options;
  const taught = options.find((o) => o.reading === rule?.reading);
  const option = taught ?? options.at(0);
  const isCertain =
    !token.alwaysAsk && (token.sure || taught !== undefined) && (rule === null || currency === rule.currency);
  return { minor: isCertain && option ? option.minor : null, reading: option?.reading ?? rule?.reading ?? 'plain', currency };
}

/** The first of these reasons in the order of `CheckReason`. */
const firstReason = (reasons: [CheckReason, boolean][]) => reasons.find(([, applies]) => applies)?.[0] ?? null;

/** What the owner's teaching and the text say, for the form. `signedAmount` is null when the amount or its direction is not certain. */
export type MessageReading = { rule: CaptureRule | null; prefill: Prefill; signedAmount: number | null; currency: CaptureCurrency | null };

/** What a message says, whatever is to be done with it. */
export function readMessage(item: CaptureItem, ctx: CaptureContext): MessageReading {
  const text = item.text ?? '';
  const { rule, action, name, payeeId, amountIndex } = taughtMeaning(item, text, ctx) ?? guessedMeaning(item, text, ctx);
  const token = amountIndex === null ? undefined : findAmounts(text)[amountIndex];
  const { minor, reading, currency } = readToken(token, rule);
  const otherAccount = isMove(action) && rule ? usableAccount(rule.otherAccountId, currency, ctx) : null;
  const { date } = postedDate(item.postedAt);
  return {
    rule,
    prefill: {
      action,
      amountIndex: token ? amountIndex : null,
      name,
      reading,
      accountId: appAccount(item.pkg, currency, ctx)?.id ?? null,
      payeeId,
      otherAccountId: otherAccount?.id ?? null,
      categoryId: action === 'spent' || action === 'refund' ? guessCategory(payeeId, date, ctx) : null,
    },
    signedAmount: minor === null || action === null || action === 'ignore' ? null : signedFor(action, minor),
    currency,
  };
}

/**
 * What to do with a message. Only wording that the owner taught is entered or marked done; everything else is checked.
 * Nothing here approves a transaction.
 */
export function decide(item: CaptureItem, ctx: CaptureContext): Decision {
  const text = item.text ?? '';
  const { rule, prefill, signedAmount, currency } = readMessage(item, ctx);
  const { action, name, payeeId, accountId, otherAccountId, categoryId } = prefill;
  if (rule && action === 'ignore') return { kind: 'done', transactionId: null };
  const check = (reason: CheckReason): Decision => ({ kind: 'check', reason, prefill, signedAmount, currency });

  if (!rule) return check('new_message');
  if (hasStopWord(text)) return check('stop_word');
  if (signedAmount === null || currency === null) return check('amount');
  if (accountId === null || (isMove(action) && (otherAccountId === null || otherAccountId === accountId))) return check('no_account');

  const q = queryFor(item, { accountId, currency, signedAmount, otherAccountId });
  const rows = rowsOfOtherApps(q, ctx);
  const similar = similarTo(q, rows, ctx);
  const has = (kind: Similar['kind']) => similar.some((f) => f.kind === kind);
  if (has('item')) return check('same_again');

  const isUnknownName = isNameUnknown(rule, name, payeeId);
  const leg = otherAccountId !== null && !isUnknownName ? enteredLeg(q, rows, ctx) : null;
  if (leg !== null) return { kind: 'done', transactionId: leg };

  const reason = firstReason([
    ['already_entered', has('transaction')],
    ['other_side', has('other_side')],
    ['scheduled', has('schedule')],
    ['money_in', action === 'money_in' || action === 'refund'],
    ['new_name', isUnknownName],
  ]);
  if (reason) return check(reason);
  return {
    kind: 'enter',
    entry: {
      accountId,
      signedAmount,
      currency,
      // A transfer has no payee.
      payeeId: otherAccountId === null ? payeeId : null,
      categoryId,
      otherAccountId,
      ...postedDate(item.postedAt),
    },
  };
}

/**
 * Whether the message names somebody that the rule does not settle. A move taught with a name in its place would take
 * money sent to anybody for a move to the owner's other account, so only the exact wording of a move is certain.
 */
function isNameUnknown(rule: CaptureRule, name: NameRange | null, payeeId: string | null): boolean {
  if (isMove(rule.action)) return name !== null;
  return payeeId === null && (name !== null || rule.payeeId !== null);
}
