import type { MonthView } from './budget';
import { neededThisMonth } from './targets';
import type { Category } from './types';

export type AutoAssignStrategy = 'underfunded' | 'assigned_last_month' | 'spent_last_month';

const ZERO = { assigned: 0, carried: 0, activity: 0, available: 0 };

/** Amounts to ADD per category, filled in array order, never exceeding Ready to Assign. */
export function autoAssign(
  view: MonthView,
  categories: Category[],
  strategy: AutoAssignStrategy,
  prev: MonthView | null,
): Record<string, number> {
  const out: Record<string, number> = {};
  let budget = Math.max(view.readyToAssign, 0);
  for (const c of categories) {
    if (budget <= 0) break;
    if (c.systemKey || c.hidden) continue;
    const cur = view.rows[c.id] ?? ZERO;
    const p = prev?.rows[c.id];
    let want = 0;
    if (strategy === 'underfunded') want = c.target ? neededThisMonth(c.target, cur, view.month) : 0;
    else if (p) want = strategy === 'assigned_last_month' ? p.assigned - cur.assigned : -p.activity - cur.assigned;
    const add = Math.min(Math.max(want, 0), budget);
    if (add > 0) {
      out[c.id] = add;
      budget -= add;
    }
  }
  return out;
}
