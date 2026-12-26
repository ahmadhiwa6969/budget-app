import type { CurrencyCode } from '../domain/currency';
import type { Category, Transaction } from '../domain/types';
import { isoMs, Overtaken, type Repository, type Sent, type TableName, Unanswered, type UpsertInput } from './repository';

export const MONTH_RE = /^\d{4}-\d{2}$/;

/** Today in the device's local time zone, YYYY-MM-DD. */
export function today(d: Date = new Date()): string {
  const p = (n: number) => String(n).padStart(2, '0');
  return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())}`;
}

/** Strip sync metadata so a fetched row can be passed back to upsert. */
export function editable<T extends { budgetId: string; updatedAt: string; deleted: boolean }>(row: T): UpsertInput<T> {
  const { budgetId: _b, updatedAt: _u, deleted: _d, ...rest } = row;
  return rest as unknown as UpsertInput<T>;
}

/** Of an error that stands for a write of the web which nobody answered. */
export const NO_ANSWER = "The server didn't answer.";

/** Which of the rows of a write that nobody answered have the times it carried. `unknown`: none, but some have been written again since. */
export type Landed = 'all' | 'none' | 'unknown' | { landed: string[] };
export async function lookFor(tx: Repository, table: TableName, sent: Sent[]): Promise<Landed> {
  const now = await tx.stampsOf!(table, sent.map((r) => r.id));
  const landed = sent.filter((r) => isoMs(now.get(r.id)) === isoMs(r.updatedAt)).map((r) => r.id);
  if (landed.length === sent.length) return 'all';
  if (landed.length) return { landed };
  return sent.some((r) => isoMs(now.get(r.id)) > isoMs(r.updatedAt)) ? 'unknown' : 'none';
}

/**
 * Runs a write, and says what became of its rows. On the web its answer can be lost on the way; the server is then asked. `sent`: that
 * can't be found out now. Throws when it wrote nothing.
 */
export async function outcomeOf(tx: Repository, table: TableName, write: () => Promise<unknown>): Promise<'all' | { landed: string[] } | { sent: Sent[] }> {
  try {
    await write();
    return 'all';
  } catch (e) {
    if (e instanceof Overtaken) return { landed: e.landed };
    if (!(e instanceof Unanswered)) throw e;
    const found = await lookFor(tx, table, e.sent).catch(() => 'unknown' as const);
    if (found === 'none') throw e;
    return found === 'unknown' ? { sent: e.sent } : found;
  }
}

/** The same, for a write that is fine only as a whole. False when that isn't known. */
export const isWritten = async (tx: Repository, table: TableName, write: () => Promise<unknown>): Promise<boolean> => (await outcomeOf(tx, table, write)) === 'all';

/** Fetches a live row or throws `{what} not found` (user-facing: the id is left out of the message). */
export async function must<T>(repo: Repository, table: TableName, id: string, what: string): Promise<T> {
  const row = await repo.get<T>(table, id);
  if (!row) throw new Error(`${what} not found`);
  return row;
}

export async function systemCategory(tx: Repository, key: NonNullable<Category['systemKey']>): Promise<Category> {
  const [c] = await tx.list<Category>('categories', { systemKey: key });
  if (!c) throw new Error(`System category "${key}" is missing (budget not seeded?)`);
  return c;
}

/** RTA and Rate change are income/system buckets: never valid as a spending or replacement target. */
export const isInflowCategory = (c: Category) => c.systemKey === 'rta' || c.systemKey === 'fx_rate_change';

/** rateMilli for a currency (IQD is always 1000). Throws on a missing or non-positive rate. */
export function makeRateFor(getRate: (c: CurrencyCode) => number) {
  return (currency: CurrencyCode): number => {
    if (currency === 'IQD') return 1000;
    const r = getRate(currency);
    if (!r || !Number.isSafeInteger(r) || r <= 0) throw new Error(`No valid exchange rate for ${currency}: ${r}`);
    return r;
  };
}

export const STARTING_BALANCE = 'Starting balance';
export const ACCOUNT_HAS_TRANSACTIONS = 'This account has transactions. Close it instead.';

/** An account can be deleted when its only transactions (if any) are its starting balance. */
export function canDeleteAccount(transactions: Pick<Transaction, 'kind' | 'name' | 'deleted'>[]): boolean {
  return transactions.every((t) => t.deleted || (t.kind === 'adjustment' && t.name === STARTING_BALANCE));
}
