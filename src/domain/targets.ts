import type { MonthView } from './budget';
import type { Category, Target } from './types';

export type TargetRow = { assigned: number; carried: number; activity: number; available: number };

function weekdaysInMonth(month: string, weekday: number): number {
  const y = Number(month.slice(0, 4));
  const m = Number(month.slice(5, 7));
  const days = new Date(Date.UTC(y, m, 0)).getUTCDate();
  const first = new Date(Date.UTC(y, m - 1, 1)).getUTCDay();
  let count = 0;
  for (let d = 0; d < days; d++) if ((first + d) % 7 === weekday) count++;
  return count;
}

function monthsLeft(month: string, date: string): number {
  const diff = (Number(date.slice(0, 4)) - Number(month.slice(0, 4))) * 12 + (Number(date.slice(5, 7)) - Number(month.slice(5, 7)));
  return Math.max(diff + 1, 1);
}

/** Remaining amount to assign this month to satisfy the target; never below 0. */
export function neededThisMonth(target: Target, row: TargetRow, month: string): number {
  switch (target.type) {
    case 'monthly':
    case 'spending_limit':
      return Math.max(target.amount - row.assigned, 0);
    case 'weekly':
      return Math.max(target.amount * weekdaysInMonth(month, target.weekday) - row.assigned, 0);
    case 'by_date': {
      const perMonth = Math.ceil(Math.max(target.amount - row.carried, 0) / monthsLeft(month, target.date));
      return Math.max(perMonth - row.assigned, 0);
    }
    case 'refill':
      return Math.max(target.amount - row.available, 0);
  }
}

/** What the target asks for in a whole month, before anything is assigned (assigned/available never subtracted). */
export function monthlyNeed(target: Target, month: string, carried: number): number {
  switch (target.type) {
    case 'monthly':
    case 'refill':
    case 'spending_limit':
      return target.amount;
    case 'weekly':
      return target.amount * weekdaysInMonth(month, target.weekday);
    case 'by_date':
      return Math.ceil(Math.max(target.amount - carried, 0) / monthsLeft(month, target.date));
  }
}

const clamp01 = (n: number) => Math.min(Math.max(n, 0), 1);

/** Progress 0..1 for progress bars. */
export function targetProgress(target: Target, row: TargetRow, month: string): number {
  if (target.type === 'by_date' || target.type === 'refill') {
    return target.amount > 0 ? clamp01(row.available / target.amount) : 1;
  }
  const denom = neededThisMonth(target, row, month) + row.assigned;
  return denom > 0 ? clamp01(row.assigned / denom) : 1;
}

const ZERO: TargetRow = { assigned: 0, carried: 0, activity: 0, available: 0 };

export function totalNeeded(view: MonthView, categories: Category[], month: string): number {
  let sum = 0;
  for (const c of categories) {
    if (c.systemKey || c.hidden || !c.target) continue;
    sum += neededThisMonth(c.target, view.rows[c.id] ?? ZERO, month);
  }
  return sum;
}
