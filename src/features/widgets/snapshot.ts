import { CURRENCIES } from '../../domain/currency';
import { formatMoney } from '../../domain/money';
import { defaultLook } from '../../domain/categoryLooks';
import { MONEY_OWED_GROUP } from '../../domain/starterCategories';
import type { Account, Category, CategoryGroup, Transaction } from '../../domain/types';
import { moneyLabel } from '../accounts/balances';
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
const LENT_PREFIX = 'Lent to ';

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
  const liabilities = open.filter((a) => a.type === 'liability');

  // Paid back = transfer from an on-budget account to a liability; the on-budget row carries the category.
  const liabilityIds = new Set(accounts.filter((a) => a.type === 'liability').map((a) => a.id));
  const onBudgetIds = new Set(accounts.filter((a) => a.type !== 'liability').map((a) => a.id));
  const latest = new Map<string, Transaction>();
  for (const t of transactions) {
    if (t.deleted || t.kind !== 'transfer' || !t.categoryId || !onBudgetIds.has(t.accountId)) continue;
    if (!t.transferAccountId || !liabilityIds.has(t.transferAccountId)) continue;
    const prev = latest.get(t.transferAccountId);
    if (!prev || `${t.date} ${t.time ?? ''} ${t.updatedAt}` > `${prev.date} ${prev.time ?? ''} ${prev.updatedAt}`)
      latest.set(t.transferAccountId, t);
  }
  const lastCategoryByLiability: Record<string, string> = {};
  for (const [liabilityId, t] of latest) if (liveById.has(t.categoryId!)) lastCategoryByLiability[liabilityId] = t.categoryId!;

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
      lent: live
        .filter((c) => owed(c) && c.name.startsWith(LENT_PREFIX))
        .map((c) => ({ categoryId: c.id, name: c.name.slice(LENT_PREFIX.length) })),
      owe: liabilities.map((a) => ({ accountId: a.id, name: a.name })),
    },
    defaultAccountId: defaultAccountId(accounts, transactions),
    lastCategoryByLiability,
  };
}
