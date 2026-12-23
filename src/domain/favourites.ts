import { digitsOf } from './keypad';
import type { Account, BudgetSetting, Category, CategoryGroup, Payee } from './types';

/** A favourite is one budget_settings row: key FAVOURITE_PREFIX + uuid, value favouriteValue(). */
export const FAVOURITE_PREFIX = 'favourite:';
export const FAVOURITE_LIMIT = 30;
export const FAVOURITE_LIMIT_REACHED = `You have ${FAVOURITE_LIMIT} favourites. Delete one to add another.`;

export type FavouriteMode = 'expense' | 'income';

export type Favourite = {
  /** The id of its budget_settings row. */
  id: string;
  name: string;
  mode: FavouriteMode;
  /** Positive minor units of the account's currency; null asks each time. */
  amount: number | null;
  accountId: string;
  payeeId: string | null;
  categoryId: string | null;
  memo: string | null;
  sort: number;
};

const VERSION = 1;

const isText = (v: unknown): v is string => typeof v === 'string';
const isTextOrNull = (v: unknown): v is string | null => v === null || isText(v);

export const isFavouriteAmount = (v: unknown): v is number | null =>
  v === null || (typeof v === 'number' && Number.isSafeInteger(v) && v > 0);

/** The stored JSON of a favourite; parseFavourites reads it back. */
export function favouriteValue(f: Omit<Favourite, 'id'>): string {
  const { name, mode, amount, accountId, payeeId, categoryId, memo, sort } = f;
  return JSON.stringify({ v: VERSION, name, mode, amount, accountId, payeeId, categoryId, memo, sort });
}

/** Null for anything that is not a favourite of this version, in every field. */
function parseFavourite(row: BudgetSetting): Favourite | null {
  let value: unknown;
  try {
    value = JSON.parse(row.value);
  } catch {
    return null;
  }
  if (typeof value !== 'object' || value === null) return null;
  const { v, name, mode, amount, accountId, payeeId, categoryId, memo, sort } = value as Record<string, unknown>;
  if (v !== VERSION || !isText(name) || name.trim() === '' || (mode !== 'expense' && mode !== 'income')) return null;
  if (!isFavouriteAmount(amount) || !isText(accountId) || typeof sort !== 'number' || !Number.isSafeInteger(sort)) return null;
  if (!isTextOrNull(payeeId) || !isTextOrNull(categoryId) || !isTextOrNull(memo)) return null;
  return { id: row.id, name, mode, amount, accountId, payeeId, categoryId, memo, sort };
}

/** By sort, then name; the id settles the rest, so that every device shows the same order. */
const inOrder = (a: Favourite, b: Favourite) =>
  a.sort - b.sort || a.name.localeCompare(b.name) || (a.id < b.id ? -1 : a.id > b.id ? 1 : 0);

/** The live, readable favourites of both modes, in display order. Rows that can't be read are skipped. */
export function parseFavourites(settings: BudgetSetting[]): Favourite[] {
  return settings
    .filter((s) => !s.deleted && s.key.startsWith(FAVOURITE_PREFIX))
    .map(parseFavourite)
    .filter((f) => f !== null)
    .sort(inOrder);
}

/**
 * Whether the category picker offers it for this mode, so that a favourite can fill it in. Ready to Assign is always
 * stored as hidden, yet it is what an income normally goes to.
 */
export function isFavouriteCategory(category: Category, mode: FavouriteMode, groups: CategoryGroup[]): boolean {
  if (category.deleted) return false;
  if (category.systemKey === 'rta') return mode === 'income';
  if (category.hidden || category.systemKey === 'fx_rate_change') return false;
  return groups.some((g) => g.id === category.groupId && !g.deleted && !g.hidden);
}

export type FavouriteFill = {
  /** Keypad digits; null: the favourite gives no amount. */
  digits: string | null;
  /** Null: the favourite's account is closed or gone, so the form uses its default account. */
  accountId: string | null;
  payeeName: string;
  categoryId: string | null;
  memo: string;
};

/**
 * What a favourite puts in the Add form; what was closed, hidden or deleted since is left out. `accounts` includes the
 * closed ones. `defaultAccountId` is the account the form falls back to: with a closed favourite account, the amount is
 * given only when that one has the same currency.
 */
export function fillFrom(
  favourite: Favourite,
  { accounts, categories, groups, payees, defaultAccountId }: {
    accounts: Account[];
    categories: Category[];
    groups: CategoryGroup[];
    payees: Payee[];
    defaultAccountId: string | null;
  },
): FavouriteFill {
  const { amount, mode } = favourite;
  const liveAccount = (id: string | null) => accounts.find((a) => a.id === id && !a.deleted);
  const own = liveAccount(favourite.accountId);
  const used = own && !own.closed ? own : liveAccount(defaultAccountId);
  const keepsAmount = own && used && !used.closed && used.currency === own.currency;

  const category = categories.find((c) => c.id === favourite.categoryId);

  return {
    digits: amount !== null && keepsAmount ? digitsOf(amount, own.currency) : null,
    accountId: own && !own.closed ? own.id : null,
    payeeName: payees.find((p) => p.id === favourite.payeeId && !p.deleted)?.name ?? '',
    categoryId: category && isFavouriteCategory(category, mode, groups) ? category.id : null,
    memo: favourite.memo ?? '',
  };
}
