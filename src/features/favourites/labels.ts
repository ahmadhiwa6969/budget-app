import { type Favourite, isFavouriteCategory } from '../../domain/favourites';
import { formatMoney } from '../../domain/money';
import type { Account, Category, CategoryGroup } from '../../domain/types';
import { categoryName } from '../transactions/useQuickAddDefaults';

/** "3,000" or "$12.50"; null without an amount, or without its account row, which has the currency to read it in. */
export function favouriteAmount(f: Favourite, accounts: Account[]): string | null {
  const currency = accounts.find((a) => a.id === f.accountId)?.currency;
  return f.amount !== null && currency ? formatMoney(f.amount, currency) : null;
}

/** The accessible name: "Taxi, 3,000". */
export const favouriteLabel = (f: Favourite, accounts: Account[]) => [f.name, favouriteAmount(f, accounts)].filter(Boolean).join(', ');

/** What a row says: the value, or what to choose and why (`missing`) when the Add form can't use the stored one any more. */
export type Part = { value: string; missing?: string };

export function accountPart(accountId: string, accounts: Account[]): Part {
  const account = accounts.find((a) => a.id === accountId);
  if (account && !account.closed) return { value: account.name };
  return { value: 'Choose an account', missing: account ? `${account.name} is closed` : 'The account was deleted' };
}

export function categoryPart(
  { categoryId, mode }: Pick<Favourite, 'categoryId' | 'mode'>,
  categories: Category[],
  groups: CategoryGroup[],
): Part {
  if (categoryId === null) return { value: 'None' };
  const category = categories.find((c) => c.id === categoryId);
  if (category && isFavouriteCategory(category, mode, groups)) return { value: categoryName(category) };
  return { value: 'Choose a category', missing: category ? `${categoryName(category)} is hidden` : 'The category was deleted' };
}
