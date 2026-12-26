import { CURRENCIES, type CurrencyCode } from './currency';
import { MONEY_OWED_GROUP } from './starterCategories';
import type { Account, Category, CategoryGroup, Transaction } from './types';

// What can be done to many chosen payments at once: the rules of the form for a single one, and the few that are narrower.

/** The rows that the app writes by itself. The form shows them, but neither changes nor deletes them. */
export const isAutomatic = (t: Pick<Transaction, 'kind'>): boolean => t.kind === 'adjustment' || t.kind === 'revaluation';

/** One payment: its row, or both halves of a transfer. */
export type Payment = Transaction[];

/** The payments that these rows belong to, each once. `byId` has the other halves; one that is gone is left out. */
export function paymentsOf(rows: Transaction[], byId: ReadonlyMap<string, Transaction>): Payment[] {
  const seen = new Set<string>();
  const out: Payment[] = [];
  for (const t of rows) {
    if (seen.has(t.id)) continue;
    const peer = t.transferPeerId ? byId.get(t.transferPeerId) : undefined;
    const payment = peer ? [t, peer] : [t];
    for (const x of payment) seen.add(x.id);
    out.push(payment);
  }
  return out;
}

/** Why a payment is left alone. */
export type Kept = 'automatic' | 'reconciled' | 'transfer' | 'debt' | 'split' | 'loan' | 'empty' | 'spending';

/** The form deletes a reconciled payment after a warning of its own; among many it could be overlooked. */
export function keptFromDelete(payment: Payment): Kept | null {
  if (payment.some(isAutomatic)) return 'automatic';
  return payment.some((t) => t.cleared === 'reconciled') ? 'reconciled' : null;
}

/** The categories that stand for a person who owes the owner money. */
export function peopleCategories(categories: Category[], groups: CategoryGroup[]): Set<string> {
  const owed = new Set(groups.filter((g) => g.name === MONEY_OWED_GROUP).map((g) => g.id));
  return new Set(categories.filter((c) => owed.has(c.groupId)).map((c) => c.id));
}

/**
 * `isReadyToAssign`: whether the new category is that one, which the form offers for income only. `owing`: the "I owe" accounts. A transfer
 * with one of them has a category in the form, so the owner hears of it.
 */
export function keptFromCategory([t]: Payment, people: ReadonlySet<string>, isReadyToAssign = false, owing: ReadonlySet<string> = new Set()): Kept | null {
  if (isAutomatic(t)) return 'automatic';
  if (t.kind === 'transfer' && owing.has(t.accountId) !== owing.has(t.transferAccountId ?? '')) return 'debt';
  if (t.kind === 'transfer' || t.kind === 'split') return t.kind;
  if (t.categoryId !== null && people.has(t.categoryId)) return 'loan';
  if (t.amount === 0) return 'empty'; // the form saves none without an amount
  return isReadyToAssign && t.amount < 0 ? 'spending' : null;
}

export type Sorted = { todo: Payment[]; kept: Partial<Record<Kept, number>> };

export function sortOut(payments: Payment[], keep: (p: Payment) => Kept | null): Sorted {
  const out: Sorted = { todo: [], kept: {} };
  for (const p of payments) {
    const why = keep(p);
    if (why) out.kept[why] = (out.kept[why] ?? 0) + 1;
    else out.todo.push(p);
  }
  return out;
}

export type Total = { currency: CurrencyCode; amount: number };

/** What comes and goes in each currency, and apart from that what transfers move, in the currency that it left in. */
export function totalsOf(payments: Payment[], accounts: Account[]): { net: Total[]; moved: Total[]; transfers: number } {
  const currencies = new Map(accounts.map((a) => [a.id, a.currency]));
  const net = new Map<CurrencyCode, number>();
  const moved = new Map<CurrencyCode, number>();
  let transfers = 0;
  for (const p of payments) {
    const isTransfer = p[0].kind === 'transfer';
    if (isTransfer) transfers++;
    const t = isTransfer ? (p.find((x) => x.amount < 0) ?? p[0]) : p[0];
    const sums = isTransfer ? moved : net;
    const currency = currencies.get(t.accountId) ?? 'IQD';
    sums.set(currency, (sums.get(currency) ?? 0) + (isTransfer ? Math.abs(t.amount) : t.amount));
  }
  const list = (sums: Map<CurrencyCode, number>) =>
    (Object.keys(CURRENCIES) as CurrencyCode[]).flatMap((currency) => (sums.has(currency) ? [{ currency, amount: sums.get(currency)! }] : []));
  return { net: list(net), moved: list(moved), transfers };
}

/** Lists of whole payments with at most `size` rows each, unless one payment alone has more. */
export function inChunks<T>(list: T[], size: number, rowsOf: (item: T) => number = () => 1): T[][] {
  const out: T[][] = [];
  let left = 0;
  for (const item of list) {
    const n = rowsOf(item);
    if (!out.length || n > left) {
      out.push([]);
      left = size;
    }
    out[out.length - 1].push(item);
    left -= n;
  }
  return out;
}

export function groupBy<T, K>(list: T[], keyOf: (item: T) => K): Map<K, T[]> {
  const out = new Map<K, T[]>();
  for (const item of list) {
    const key = keyOf(item);
    const group = out.get(key);
    if (group) group.push(item);
    else out.set(key, [item]);
  }
  return out;
}
