import type { CurrencyCode } from '../../domain/currency';
import { ALWAYS_GROUPS, STARTER_CATEGORIES } from '../../domain/starterCategories';
import type { Account } from '../../domain/types';

export type DraftAccount = {
  /** Local identity for the list; not stored. */
  key: string;
  name: string;
  type: Account['type'];
  currency: CurrencyCode;
  /** Minor units of the account's currency. */
  startingBalance: number;
  enabled: boolean;
};

/** Everything the first-run steps collect. Nothing is written until "Finish". */
export type OnboardingDraft = {
  name: string;
  accounts: DraftAccount[];
  selectedCategories: string[];
  /** The USD rate in rateMilli (IQD×1000 per $1) the user will save; null when none. */
  usdRateMilli: number | null;
  /** The live USD rate fetched in the rate step; null when it could not be fetched. */
  liveUsdRateMilli: number | null;
};

export const SUGGESTED_ACCOUNTS: Omit<DraftAccount, 'startingBalance' | 'enabled'>[] = [
  { key: 'qi-card', name: 'Qi Card', type: 'card', currency: 'IQD' },
  { key: 'fib', name: 'FIB', type: 'wallet', currency: 'IQD' },
  { key: 'fastpay', name: 'FastPay', type: 'wallet', currency: 'IQD' },
  { key: 'cash-wallet', name: 'Cash · wallet', type: 'cash', currency: 'IQD' },
  { key: 'cash-home', name: 'Cash · home', type: 'cash', currency: 'IQD' },
  { key: 'usd-cash', name: 'USD cash', type: 'cash', currency: 'USD' },
];

/** The starter categories the user can pick from (the always-created groups are not choices). */
export const CHOOSABLE_GROUPS = STARTER_CATEGORIES.filter((g) => !ALWAYS_GROUPS.has(g.group));

export function initialDraft(): OnboardingDraft {
  return {
    name: '',
    accounts: SUGGESTED_ACCOUNTS.map((a) => ({ ...a, startingBalance: 0, enabled: true })),
    selectedCategories: CHOOSABLE_GROUPS.flatMap((g) => g.categories),
    usdRateMilli: null,
    liveUsdRateMilli: null,
  };
}
