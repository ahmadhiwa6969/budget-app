import type { CurrencyCode } from '../domain/currency';
import type { Category, Transaction } from '../domain/types';
import type { Repository, TableName, UpsertInput } from './repository';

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

/**
 * Runs a write. On the web its answer can be lost on the way, so after an error `isThere` looks whether it happened. False when that can't be
 * found out either; throws when it didn't happen.
 */
export async function isWritten(tx: Repository, write: () => Promise<unknown>, isThere: () => Promise<boolean>): Promise<boolean> {
  try {
    await write();
    return true;
  } catch (e) {
    if (!tx.isPiecemeal) throw e;
    let is: boolean;
    try {
      is = await isThere();
    } catch {
      return false;
    }
    if (!is) throw e;
    return true;
  }
}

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
