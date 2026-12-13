import { monthlyNeed, neededThisMonth, targetProgress, totalNeeded } from '../../src/domain/targets';
import type { Category } from '../../src/domain/types';
import type { MonthView } from '../../src/domain/budget';

const row = (o: Partial<{ assigned: number; carried: number; activity: number; available: number }> = {}) => ({
  assigned: 0, carried: 0, activity: 0, available: 0, ...o,
});

describe('neededThisMonth', () => {
  it('monthly', () => {
    expect(neededThisMonth({ type: 'monthly', amount: 500000 }, row({ assigned: 300000 }), '2026-12')).toBe(200000);
    expect(neededThisMonth({ type: 'monthly', amount: 500000 }, row({ assigned: 600000 }), '2026-12')).toBe(0);
  });
  it('weekly counts weekdays in month', () => {
    expect(neededThisMonth({ type: 'weekly', amount: 25000, weekday: 4 }, row(), '2026-12')).toBe(125000);
    expect(neededThisMonth({ type: 'weekly', amount: 25000, weekday: 4 }, row({ assigned: 25000 }), '2026-12')).toBe(100000);
  });
  it('by_date', () => {
    const t = { type: 'by_date', amount: 6000000, date: '2027-06' } as const;
    expect(neededThisMonth(t, row({ carried: 2400000 }), '2026-12')).toBe(514286);
    expect(neededThisMonth(t, row({ carried: 2400000, assigned: 600000 }), '2026-12')).toBe(0);
    expect(neededThisMonth(t, row({ carried: 0 }), '2027-08')).toBe(6000000);
  });
  it('refill', () => {
    expect(neededThisMonth({ type: 'refill', amount: 150000 }, row({ available: 90000 }), '2026-12')).toBe(60000);
  });
  it('spending_limit', () => {
    expect(neededThisMonth({ type: 'spending_limit', amount: 150000 }, row({ assigned: 50000 }), '2026-12')).toBe(100000);
  });
});

describe('targetProgress', () => {
  it('monthly', () => {
    expect(targetProgress({ type: 'monthly', amount: 500000 }, row({ assigned: 250000 }), '2026-12')).toBe(0.5);
    expect(targetProgress({ type: 'monthly', amount: 500000 }, row({ assigned: 900000 }), '2026-12')).toBe(1);
  });
  it('refill and by_date use available', () => {
    expect(targetProgress({ type: 'refill', amount: 100 }, row({ available: 25 }), '2026-12')).toBe(0.25);
    expect(targetProgress({ type: 'by_date', amount: 100, date: '2027-06' }, row({ available: 500 }), '2026-12')).toBe(1);
    expect(targetProgress({ type: 'by_date', amount: 100, date: '2027-06' }, row({ available: -5 }), '2026-12')).toBe(0);
  });
  it('zero denominator is 1', () => {
    expect(targetProgress({ type: 'monthly', amount: 0 }, row(), '2026-12')).toBe(1);
  });
});

const base = { budgetId: 'b', updatedAt: '', deleted: false };
const cat = (id: string, extra: Partial<Category> = {}): Category => ({
  ...base, id, groupId: 'g', name: id, sort: 0, hidden: false, icon: null, color: null, systemKey: null, target: null, ...extra,
});

describe('totalNeeded', () => {
  it('sums visible non-system categories with targets', () => {
    const view: MonthView = {
      month: '2026-12', readyToAssign: 0, needsCategory: 0, overspentLastMonth: 0,
      rows: { a: row({ assigned: 100 }), b: row(), c: row(), d: row(), e: row() },
    };
    const cats = [
      cat('a', { target: { type: 'monthly', amount: 300 } }),
      cat('b', { target: { type: 'monthly', amount: 50 } }),
      cat('c'),
      cat('d', { hidden: true, target: { type: 'monthly', amount: 999 } }),
      cat('e', { systemKey: 'bank_fees', target: { type: 'monthly', amount: 999 } }),
    ];
    expect(totalNeeded(view, cats, '2026-12')).toBe(250);
  });
});

describe('monthlyNeed', () => {
  it('monthly', () => {
    expect(monthlyNeed({ type: 'monthly', amount: 500_000 }, '2026-12', 0)).toBe(500_000);
  });
  it('weekly counts that weekday in the month', () => {
    expect(monthlyNeed({ type: 'weekly', amount: 25_000, weekday: 4 }, '2026-12', 0)).toBe(125_000);
  });
  it('by_date spreads what is left over the months left', () => {
    expect(monthlyNeed({ type: 'by_date', amount: 6_000_000, date: '2027-06' }, '2026-12', 2_400_000)).toBe(514_286);
  });
  it('refill and spending_limit count at their amount (assigned/available never subtracted)', () => {
    expect(monthlyNeed({ type: 'refill', amount: 150_000 }, '2026-12', 0)).toBe(150_000);
    expect(monthlyNeed({ type: 'spending_limit', amount: 150_000 }, '2026-12', 0)).toBe(150_000);
  });
});
