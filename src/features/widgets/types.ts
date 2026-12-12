import type { CurrencyCode } from '../../domain/currency';
import type { Account } from '../../domain/types';

/** Setting key: '0' hides amounts on widgets, '1' (or absent) shows them. */
export const KEY_WIDGET_AMOUNTS = 'widgets.showAmounts';

/** Everything the home-screen widgets display. Holds no tokens, session data or secrets. */
export type WidgetSnapshot = {
  v: 1;
  writtenAt: string; // ISO
  ready: boolean; // budget id present and seeded
  budgetId: string | null;
  showAmounts: boolean;
  rtaText: string; // formatMoney(rta,'IQD',{withCode:true}) or '•••••'
  accounts: { id: string; name: string; currency: CurrencyCode; decimals: number; type: Account['type']; balanceText: string }[];
  categories: { id: string; name: string; group: string; systemKey: string | null; icon: string | null; color: string }[];
  chips: { expense: string[]; income: string[] }; // category ids, at most 4 each
  people: {
    lent: { categoryId: string; name: string }[]; // "Lent to X" -> name "X"
    owe: { accountId: string; name: string }[]; // open liability accounts
  };
  defaultAccountId: string | null;
  lastCategoryByLiability: Record<string, string>; // liability account id -> category id
};

export const HIDDEN_AMOUNT = '•••••';

export const EMPTY_SNAPSHOT = (writtenAt: string): WidgetSnapshot => ({
  v: 1,
  writtenAt,
  ready: false,
  budgetId: null,
  showAmounts: true,
  rtaText: HIDDEN_AMOUNT,
  accounts: [],
  categories: [],
  chips: { expense: [], income: [] },
  people: { lent: [], owe: [] },
  defaultAccountId: null,
  lastCategoryByLiability: {},
});
