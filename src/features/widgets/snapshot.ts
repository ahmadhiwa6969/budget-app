import { CURRENCIES } from '../../domain/currency';
import { formatMoney } from '../../domain/money';
import { defaultLook } from '../../domain/categoryLooks';
import { MONEY_OWED_GROUP } from '../../domain/starterCategories';
import type { Account, Category, CategoryGroup, Transaction } from '../../domain/types';
import { moneyLabel } from '../accounts/balances';
import { lastCategoryByLiability, lentPeople, owePeople } from '../transactions/loan';
import { rankByUse, rankInflows } from '../transactions/mostUsedCategories';
import { categoryName, defaultAccountId, openAccounts } from '../transactions/useQuickAddDefaults';
import { HIDDEN_AMOUNT, type WidgetSnapshot } from './types';

export type SnapshotInput = {
  budgetId: string | null;
  seeded: boolean;
  showAmounts: boolean;
  accounts: Account[];
  categories: Category[];
  groups: CategoryGroup[];
  transactions: Transaction[];
  rtaIqd: number;
  balances: Record<string, number>; // account id -> balance in the account's minor units
  now: string; // ISO timestamp (or a 'YYYY-MM-DD' date)
};

const MAX_CHIPS = 4;

/** Pure: the data the widgets show. With showAmounts off, no amount text is produced at all. */
export function buildSnapshot(input: SnapshotInput): WidgetSnapshot {
  const { accounts, categories, groups, transactions, balances } = input;
  const groupById = new Map(groups.map((g) => [g.id, g]));
  const groupName = (c: Category) => groupById.get(c.groupId)?.name ?? '';
  const amount = (text: string) => (input.showAmounts ? text : HIDDEN_AMOUNT);

  // Group order, then category order. Ready to Assign stays pickable even though it lives in a hidden group.
  const live = categories
    .filter((c) => !c.deleted && (!c.hidden || c.systemKey === 'rta'))
    .sort((a, b) => (groupById.get(a.groupId)?.sort ?? 0) - (groupById.get(b.groupId)?.sort ?? 0) || a.sort - b.sort);
  const liveById = new Map(live.map((c) => [c.id, c]));
  const owed = (c: Category) => groupName(c) === MONEY_OWED_GROUP;

  const useCounts = (keep: (t: Transaction, c: Category) => boolean) =>
    rankByUse(transactions, liveById, input.now, keep);

  const spending = (c: Category) => c.systemKey === null && !owed(c);
  const mostUsed = useCounts((t, c) => t.amount < 0 && spending(c));
  const fallback = live.filter(spending).map((c) => c.id);
  const expense = [...new Set([...mostUsed, ...fallback])].slice(0, MAX_CHIPS);

  const rta = live.find((c) => c.systemKey === 'rta');
  // Ready to Assign, then the categories inflows were filed under most (refunds, reimbursements...).
  const inflowUsed = rankInflows(transactions, liveById, input.now, spending);
  const income = [...(rta ? [rta.id] : []), ...inflowUsed].slice(0, MAX_CHIPS);

  const open = openAccounts(accounts);

  return {
    v: 1,
    writtenAt: input.now,
    ready: input.budgetId !== null && input.seeded,
    budgetId: input.budgetId,
    showAmounts: input.showAmounts,
    rtaText: amount(formatMoney(input.rtaIqd, 'IQD', { withCode: true })),
    accounts: open.map((a) => ({
      id: a.id,
      name: a.name,
      currency: a.currency,
      decimals: CURRENCIES[a.currency].decimals,
      type: a.type,
      balanceText: amount(moneyLabel(balances[a.id] ?? 0, a.currency)),
    })),
    categories: live.map((c) => ({
      id: c.id,
      name: categoryName(c),
      group: groupName(c),
      systemKey: c.systemKey,
      icon: c.icon,
      color: c.color ?? defaultLook(c.name, groupName(c)).color,
    })),
    chips: { expense, income },
    people: {
      lent: lentPeople(categories, groups).map((p) => ({ categoryId: p.id, name: p.name })),
      owe: owePeople(accounts).map((p) => ({ accountId: p.id, name: p.name })),
    },
    defaultAccountId: defaultAccountId(accounts, transactions),
    lastCategoryByLiability: lastCategoryByLiability(accounts, transactions, liveById),
  };
}
