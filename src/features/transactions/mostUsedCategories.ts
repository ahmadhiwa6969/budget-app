import type { Category, Transaction } from '../../domain/types';
import { addDays } from './format';

export const MOST_USED_WINDOW_DAYS = 60;

/**
 * Ids of the given (live) categories used by normal transactions in the last 60 days that pass `keep`,
 * most-used first, ties by name. Shared by the widget chips and the category picker.
 */
export function rankByUse(
  transactions: Transaction[],
  live: Map<string, Category>,
  now: string,
  keep: (t: Transaction, c: Category) => boolean,
): string[] {
  const since = addDays(now.slice(0, 10), -MOST_USED_WINDOW_DAYS);
  const counts = new Map<string, number>();
  for (const t of transactions) {
    if (t.deleted || t.kind !== 'normal' || !t.categoryId || t.date < since) continue;
    const c = live.get(t.categoryId);
    if (c && keep(t, c)) counts.set(c.id, (counts.get(c.id) ?? 0) + 1);
  }
  return [...counts.entries()]
    .sort((a, b) => b[1] - a[1] || live.get(a[0])!.name.localeCompare(live.get(b[0])!.name))
    .map(([id]) => id);
}

/** The picker's most-used row: expenses in spending categories (no system ones, no deleted/hidden). */
export function mostUsedCategories(transactions: Transaction[], categories: Category[], now: string, limit = 4): Category[] {
  const live = new Map(categories.filter((c) => !c.deleted && !c.hidden && c.systemKey === null).map((c) => [c.id, c]));
  return rankByUse(transactions, live, now, (t) => t.amount < 0)
    .slice(0, limit)
    .map((id) => live.get(id)!);
}
