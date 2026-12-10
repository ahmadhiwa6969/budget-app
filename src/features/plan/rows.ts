import type { MonthView } from '../../domain/budget';
import { neededThisMonth, targetProgress } from '../../domain/targets';
import type { Category } from '../../domain/types';

const ZERO = { assigned: 0, carried: 0, activity: 0, available: 0 };

/** Available, needed-this-month and progress (null without a target) for a category in a month. */
export function computeBudgetRow(view: MonthView, c: Category, month: string) {
  const row = view.rows[c.id] ?? ZERO;
  return {
    available: row.available,
    needed: c.target ? neededThisMonth(c.target, row, month) : 0,
    progress: c.target ? targetProgress(c.target, row, month) : null,
  };
}
