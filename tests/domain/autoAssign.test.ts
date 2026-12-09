import { autoAssign } from '../../src/domain/autoAssign';
import type { Category } from '../../src/domain/types';
import type { MonthView } from '../../src/domain/budget';

const base = { budgetId: 'b', updatedAt: '', deleted: false };
const cat = (id: string, extra: Partial<Category> = {}): Category => ({
  ...base, id, groupId: 'g', name: id, sort: 0, hidden: false, icon: null, color: null, systemKey: null, target: null, ...extra,
});
const r = (assigned: number, activity = 0) => ({ assigned, activity, available: 0, carried: 0 });
const view = (rta: number, rows: MonthView['rows'], month = '2026-12'): MonthView => ({
  month, readyToAssign: rta, needsCategory: 0, overspentLastMonth: 0, rows,
});

describe('autoAssign', () => {
  const cats = [
    cat('a', { target: { type: 'monthly', amount: 80000 } }),
    cat('b', { target: { type: 'monthly', amount: 50000 } }),
    cat('c'),
  ];
  const v = view(100000, { a: r(0), b: r(0), c: r(0) });

  it('underfunded fills in order up to RTA', () => {
    expect(autoAssign(v, cats, 'underfunded', null)).toEqual({ a: 80000, b: 20000 });
  });
  it('skips hidden and system categories', () => {
    const cs = [cat('h', { hidden: true, target: { type: 'monthly', amount: 10 } }),
      cat('s', { systemKey: 'bank_fees', target: { type: 'monthly', amount: 10 } }), ...cats];
    expect(autoAssign(v, cs, 'underfunded', null)).toEqual({ a: 80000, b: 20000 });
  });
  it('negative RTA yields nothing', () => {
    expect(autoAssign(view(-5, v.rows), cats, 'underfunded', null)).toEqual({});
  });
  it('assigned_last_month', () => {
    const prev = view(0, { a: r(30000), b: r(0), c: r(70000) }, '2026-11');
    expect(autoAssign(v, cats, 'assigned_last_month', prev)).toEqual({ a: 30000, c: 70000 });
    expect(autoAssign(v, cats, 'assigned_last_month', null)).toEqual({});
  });
  it('spent_last_month subtracts already assigned', () => {
    const prev = view(0, { a: r(0, -40000), b: r(0, -10000), c: r(0, 5000) }, '2026-11');
    const cur = view(100000, { a: r(15000), b: r(0), c: r(0) });
    expect(autoAssign(cur, cats, 'spent_last_month', prev)).toEqual({ a: 25000, b: 10000 });
  });
});
