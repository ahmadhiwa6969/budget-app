import type { Account, Assignment, Category, Subtransaction, Transaction } from './types';

/** Display name: the Ready to Assign system category reads as "Ready to Assign". */
export const categoryName = (c: Category) => (c.systemKey === 'rta' ? 'Ready to Assign' : c.name);

export type BudgetInput = {
  /** Needed to tell off-budget ("I owe", type 'liability') accounts apart. */
  accounts: Account[];
  categories: Category[];
  transactions: Transaction[];
  subtransactions: Subtransaction[];
  assignments: Assignment[];
};

export type CategoryMonth = { assigned: number; activity: number; available: number; carried: number };

export type MonthView = {
  month: string;
  readyToAssign: number;
  needsCategory: number;
  overspentLastMonth: number;
  rows: Record<string, CategoryMonth>;
  /** Σ activity per row category over every month (e.g. what a "Money owed" person still owes: −this). */
  lifetimeActivity?: Record<string, number>;
};

const monthOf = (date: string) => date.slice(0, 7);

function nextMonth(m: string): string {
  const y = Number(m.slice(0, 4));
  const mo = Number(m.slice(5, 7));
  return mo === 12 ? `${y + 1}-01` : `${y}-${String(mo + 1).padStart(2, '0')}`;
}

function prevMonth(m: string): string {
  const y = Number(m.slice(0, 4));
  const mo = Number(m.slice(5, 7));
  return mo === 1 ? `${y - 1}-12` : `${y}-${String(mo - 1).padStart(2, '0')}`;
}

export type LinesInput = Omit<BudgetInput, 'assignments'>;

export type BudgetLine = {
  /** The parent transaction's id (split subs carry their parent's). */
  transactionId: string;
  date: string;
  categoryId: string | null;
  amountIqd: number;
  kind: Transaction['kind'];
  accountId: string;
  /** The parent transaction's payee. */
  payeeId: string | null;
};

/**
 * Every line the budget books, in input order: transactions on on-budget accounts ("I owe" accounts are
 * tracking accounts and never touch the budget); a transfer only when its peer is an "I owe" account
 * (repaying debt is spending, borrowing is income — between two on-budget accounts it moves money without
 * changing it); a live split's live subs (kind 'normal') plus its non-zero remainder (categoryId null).
 */
export function forEachBudgetLine(input: LinesInput, visit: (l: BudgetLine) => void): void {
  const offBudget = new Set(input.accounts.filter((a) => a.type === 'liability').map((a) => a.id));
  const emit = (t: Transaction, categoryId: string | null, amountIqd: number, kind: Transaction['kind']) =>
    visit({ transactionId: t.id, date: t.date, categoryId, amountIqd, kind, accountId: t.accountId, payeeId: t.payeeId });

  const liveParents = new Map<string, Transaction>();
  const subSums = new Map<string, number>();
  for (const t of input.transactions) {
    if (t.deleted || offBudget.has(t.accountId)) continue;
    if (t.kind === 'transfer') {
      if (t.transferAccountId !== null && offBudget.has(t.transferAccountId)) emit(t, t.categoryId, t.amountIqd, t.kind);
      continue;
    }
    if (t.kind === 'split') {
      liveParents.set(t.id, t);
      subSums.set(t.id, 0);
      continue;
    }
    emit(t, t.categoryId, t.amountIqd, t.kind);
  }
  for (const s of input.subtransactions) {
    if (s.deleted) continue;
    const p = liveParents.get(s.transactionId);
    if (!p) continue;
    subSums.set(p.id, (subSums.get(p.id) ?? 0) + s.amountIqd);
    emit(p, s.categoryId, s.amountIqd, 'normal');
  }
  for (const [id, p] of liveParents) {
    const diff = p.amountIqd - (subSums.get(id) ?? 0);
    if (diff !== 0) emit(p, null, diff, 'normal');
  }
}

/** The lines that computeBudget books as uncategorised: no category, or one that was deleted. A correction needs none. */
export function uncategorisedLines(input: LinesInput): BudgetLine[] {
  const known = new Set(input.categories.filter((c) => !c.deleted).map((c) => c.id));
  const out: BudgetLine[] = [];
  forEachBudgetLine(input, (l) => {
    if (l.categoryId !== null ? !known.has(l.categoryId) : l.kind !== 'adjustment' && l.kind !== 'revaluation') out.push(l);
  });
  return out;
}

export function computeBudget(input: BudgetInput, month: string): MonthView {
  const rowCats: string[] = [];
  const rtaCats = new Set<string>();
  for (const c of input.categories) {
    if (c.deleted) continue;
    if (c.systemKey === 'rta' || c.systemKey === 'fx_rate_change') rtaCats.add(c.id);
    else rowCats.push(c.id);
  }
  const rowSet = new Set(rowCats);

  // Per-month indexes.
  const activity = new Map<string, Map<string, number>>(); // month -> cat -> sum
  const assigned = new Map<string, Map<string, number>>();
  const inflow = new Map<string, number>();
  const needs = new Map<string, number>();
  const first: { m: string | null } = { m: null };
  const touch = (m: string) => {
    if (first.m === null || m < first.m) first.m = m;
  };
  const add = (idx: Map<string, Map<string, number>>, m: string, c: string, v: number) => {
    let inner = idx.get(m);
    if (!inner) idx.set(m, (inner = new Map()));
    inner.set(c, (inner.get(c) ?? 0) + v);
  };
  const bump = (idx: Map<string, number>, m: string, v: number) => idx.set(m, (idx.get(m) ?? 0) + v);

  const uncategorised = (m: string, iqd: number) => {
    bump(needs, m, iqd);
    bump(inflow, m, iqd);
    touch(m);
  };

  const line = (m: string, categoryId: string | null, iqd: number, kind: Transaction['kind']) => {
    if (categoryId !== null && rtaCats.has(categoryId)) {
      bump(inflow, m, iqd);
      touch(m);
    } else if (categoryId !== null && rowSet.has(categoryId)) {
      add(activity, m, categoryId, iqd);
      touch(m);
    } else if (categoryId === null && (kind === 'adjustment' || kind === 'revaluation')) {
      bump(inflow, m, iqd);
      touch(m);
    } else {
      // null category (normal) or deleted/unknown category: treat as uncategorised.
      uncategorised(m, iqd);
    }
  };

  // A split remainder arrives as an uncategorised 'normal' line, so it lands in "needs a category".
  forEachBudgetLine(input, (l) => line(monthOf(l.date), l.categoryId, l.amountIqd, l.kind));

  let totalAssigned = 0;
  for (const a of input.assignments) {
    if (a.deleted || !rowSet.has(a.categoryId)) continue;
    add(assigned, a.month, a.categoryId, a.amountIqd);
    totalAssigned += a.amountIqd;
    touch(a.month);
  }

  const rows: Record<string, CategoryMonth> = {};
  for (const id of rowCats) rows[id] = { assigned: 0, activity: 0, available: 0, carried: 0 };

  const lifetimeActivity: Record<string, number> = {};
  for (const inner of activity.values())
    for (const [c, v] of inner) lifetimeActivity[c] = (lifetimeActivity[c] ?? 0) + v;

  const result: MonthView = { month, readyToAssign: 0, needsCategory: 0, overspentLastMonth: 0, rows, lifetimeActivity };
  const earliest = first.m;
  if (earliest === null || month < earliest) return result;

  const prevAvail = new Map<string, number>();
  let inflowSum = 0;
  let overspentBefore = 0; // Σ_{k<m} Σ_c min(available,0)
  const lastMonth = prevMonth(month);

  for (let m: string = earliest; m <= month; m = nextMonth(m)) {
    inflowSum += inflow.get(m) ?? 0;
    const isTarget = m === month;
    let overspent = 0;
    for (const id of rowCats) {
      const carried = Math.max(prevAvail.get(id) ?? 0, 0);
      const a = assigned.get(m)?.get(id) ?? 0;
      const act = activity.get(m)?.get(id) ?? 0;
      const available = carried + a + act;
      prevAvail.set(id, available);
      if (available < 0) overspent += available;
      if (isTarget) rows[id] = { assigned: a, activity: act, available, carried };
    }
    if (m === lastMonth) result.overspentLastMonth = overspent;
    if (isTarget) break; // not only `m <= month`: the month after 9999-12 sorts before it
    overspentBefore += overspent;
  }

  result.needsCategory = needs.get(month) ?? 0;
  result.readyToAssign = inflowSum - totalAssigned + overspentBefore;
  return result;
}
