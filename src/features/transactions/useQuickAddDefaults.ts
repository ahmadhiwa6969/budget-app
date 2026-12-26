import { useMemo } from 'react';
import { isInflowCategory } from '../../data/serviceUtils';
import type {
  Account,
  Category,
  CategoryGroup,
  Payee,
  ScheduledTransaction,
  Subtransaction,
  Transaction,
  TransferShortcut,
} from '../../domain/types';
import type { Ledger } from '../accounts/balances';
import { useLedger } from '../accounts/useLedger';
import { useRows } from '../shared/useRows';
import { addDays } from './format';

export type QuickAddData = NonNullable<ReturnType<typeof useLedger>> & {
  groups: CategoryGroup[];
  subtransactions: Subtransaction[];
  shortcuts: TransferShortcut[];
  schedules: ScheduledTransaction[];
};

/** Everything the add screen reads; null until loaded. Live-updating. */
export function useQuickAddData(): QuickAddData | null {
  const ledger = useLedger();
  const groups = useRows<CategoryGroup>('category_groups');
  const subtransactions = useRows<Subtransaction>('subtransactions');
  const shortcuts = useRows<TransferShortcut>('transfer_shortcuts');
  const schedules = useRows<ScheduledTransaction>('scheduled_transactions');
  return useMemo(
    () =>
      ledger && groups && subtransactions && shortcuts && schedules
        ? { ...ledger, groups, subtransactions, shortcuts, schedules }
        : null,
    [ledger, groups, subtransactions, shortcuts, schedules],
  );
}

const bySort = (a: Account, b: Account) => a.sort - b.sort;
export const openAccounts = (accounts: Account[]) => accounts.filter((a) => !a.closed).sort(bySort);
export const onBudgetAccounts = (accounts: Account[]) => openAccounts(accounts).filter((a) => a.type !== 'liability');

/**
 * The `param` account if it exists and is open; else the account of the latest-written user transaction (normal,
 * split or transfer) if open and on budget; else the first open on-budget account. A transfer between two such accounts
 * counts for the one the money left: after an exchange, the next amount must not turn into the other currency.
 */
export function defaultAccountId(accounts: Account[], transactions: Transaction[], param?: string): string | null {
  if (param && accounts.some((a) => a.id === param && !a.closed)) return param;
  const candidates = onBudgetAccounts(accounts);
  const last = transactions
    .filter((t) => !t.deleted && (t.kind === 'normal' || t.kind === 'split' || t.kind === 'transfer'))
    .filter((t) => candidates.some((a) => a.id === t.accountId))
    .filter((t) => !(t.kind === 'transfer' && t.amount > 0 && candidates.some((a) => a.id === t.transferAccountId)))
    .reduce<Transaction | null>((best, t) => (!best || t.updatedAt > best.updatedAt ? t : best), null);
  return last?.accountId ?? candidates[0]?.id ?? null;
}

export const payeeNamed = (payees: Payee[], name: string) => {
  const n = name.trim().toLowerCase();
  return n === '' ? undefined : payees.find((p) => p.name.trim().toLowerCase() === n);
};

/**
 * Up to 5 payees: with no text the most recently used; else names containing the text (prefix
 * matches first). Empty when the text already names a payee exactly.
 */
export function matchPayees(payees: Payee[], transactions: Transaction[], text: string): Payee[] {
  const q = text.trim().toLowerCase();
  if (q === '') {
    const latest = new Map<string, string>();
    for (const t of transactions)
      if (t.payeeId && !t.deleted && (latest.get(t.payeeId) ?? '') < t.updatedAt) latest.set(t.payeeId, t.updatedAt);
    return payees
      .filter((p) => latest.has(p.id))
      .sort((a, b) => latest.get(b.id)!.localeCompare(latest.get(a.id)!))
      .slice(0, 5);
  }
  if (payeeNamed(payees, text)) return [];
  const starts = (p: Payee) => (p.name.toLowerCase().startsWith(q) ? 0 : 1);
  return payees
    .filter((p) => p.name.toLowerCase().includes(q))
    .sort((a, b) => starts(a) - starts(b) || a.name.localeCompare(b.name))
    .slice(0, 5);
}

/**
 * Suggested expense categories: the payee's default (when it is a spending category) plus the 2
 * most-used categories of normal expenses in the last 60 days (no system categories).
 */
export function suggestedCategories(
  ledger: Pick<Ledger, 'categories' | 'transactions'>,
  payeeDefaultId: string | null,
  now: string,
): Category[] {
  const live = new Map(ledger.categories.filter((c) => !c.deleted && !c.hidden).map((c) => [c.id, c]));
  const payeeDefault = payeeDefaultId ? live.get(payeeDefaultId) : undefined;
  const first = payeeDefault && !isInflowCategory(payeeDefault) ? [payeeDefault] : [];
  const since = addDays(now, -60);
  const counts = new Map<string, number>();
  for (const t of ledger.transactions) {
    if (t.deleted || t.kind !== 'normal' || t.amount >= 0 || !t.categoryId || t.date < since) continue;
    const c = live.get(t.categoryId);
    if (!c || c.systemKey !== null || c.id === payeeDefault?.id) continue;
    counts.set(c.id, (counts.get(c.id) ?? 0) + 1);
  }
  const top = [...counts.entries()]
    .sort((a, b) => b[1] - a[1] || live.get(a[0])!.name.localeCompare(live.get(b[0])!.name))
    .slice(0, 2)
    .map(([id]) => live.get(id)!);
  return [...first, ...top];
}

export { categoryName } from '../../domain/budget';
