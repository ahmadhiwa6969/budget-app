import {
  debtLines,
  forecast,
  lastPaymentCategory,
  monthLabel,
  paceMonths,
  targetsMonthlyNeed,
  type Forecast,
  type ForecastPoint,
} from '../../src/domain/forecast';
import type { ReportInput } from '../../src/domain/reports';
import type { Target } from '../../src/domain/types';
import { acct, base, cat, F, P, rate, transfer, tx } from '../support/reportFixtures';

const withTarget = (x: ReportInput, categoryId: string, target: Target): ReportInput => ({
  ...x,
  categories: x.categories.map((c) => (c.id === categoryId ? { ...c, target } : c)),
});

test('pace months: the last 3 complete months, fewer for a young budget, none without history', () => {
  expect(paceMonths(P, '2026-12')).toEqual(['2026-09', '2026-10', '2026-11']);
  const young = { ...P, transactions: P.transactions.filter((t) => t.date >= '2026-11' || t.accountId === 'loan') };
  expect(paceMonths(young, '2026-12')).toEqual(['2026-11']);
  expect(paceMonths({ ...P, transactions: P.transactions.filter((t) => t.date >= '2026-12') }, '2026-12')).toEqual([]);
});

test('pace months: a first month that starts after the 3rd is partial and left out', () => {
  const late = (day: string): ReportInput => ({
    ...P,
    transactions: [
      ...P.transactions.filter((t) => t.date >= '2026-12' || t.accountId === 'loan'),
      tx({ account: 'cash', cat: 'rta', date: `2026-10-${day}`, iqd: 100_000, kind: 'adjustment' }),
      tx({ account: 'cash', cat: 'groceries', date: '2026-11-05', iqd: -300_000 }),
    ],
  });
  expect(paceMonths(late('24'), '2026-12')).toEqual(['2026-11']);
  expect(paceMonths(late('03'), '2026-12')).toEqual(['2026-10', '2026-11']);
  expect(paceMonths(late('04'), '2026-12')).toEqual(['2026-11']);
  // Started on 24 November: no complete month yet.
  const nov24: ReportInput = { ...P, transactions: [...P.transactions.filter((t) => t.date >= '2026-12' || t.accountId === 'loan'), tx({ account: 'cash', cat: 'groceries', date: '2026-11-24', iqd: -10_000 })] };
  expect(paceMonths(nov24, '2026-12')).toEqual([]);
  expect(forecast(nov24, '2026-12', 6)).toEqual({ kind: 'needsHistory' });
  // A month with only assignments (no dated rows) is partial.
  const asgOnly: ReportInput = { ...P, transactions: P.transactions.filter((t) => t.date >= '2026-11' || t.accountId === 'loan'), assignments: [{ ...base, id: 'aX', categoryId: 'rent', month: '2026-10', amountIqd: 1 }] };
  expect(paceMonths(asgOnly, '2026-12')).toEqual(['2026-11']);
});

test('forecast from history: 6 months, net worth with the debt paid down', () => {
  const f = forecast(P, '2026-12', 6);
  expect(f).toMatchObject({ kind: 'ready', monthsUsed: 3, income: 1_100_000, spending: 430_000, basis: 'history', net: 670_000, runOutMonth: null });
  if (f.kind !== 'ready') throw new Error();
  expect(f.points.map((p) => p.wallets)).toEqual([2_630_000, 3_300_000, 3_970_000, 4_640_000, 5_310_000, 5_980_000]);
  expect(f.points[0]).toEqual({ month: '2027-01', wallets: 2_630_000, netWorth: 1_750_000 }); // − (910,000 − 30,000)
  expect(f.points[5]).toEqual({ month: '2027-06', wallets: 5_980_000, netWorth: 5_250_000 }); // − 730,000
  expect(f.debts).toEqual({ kind: 'paidOffBy', month: '2029-07' }); // ceil(910,000 / 30,000) = 31
  expect(forecast(P, '2026-12', 3)).toMatchObject({ points: [{ month: '2027-01' }, { month: '2027-02' }, { month: '2027-03', wallets: 3_970_000 }] });
  expect((forecast(P, '2026-12', 12) as { points: ForecastPoint[] }).points[11].wallets).toBe(10_000_000);
});

test('targets above history drive spending; wallets run out inside the horizon only', () => {
  const T = withTarget(P, 'rent', { type: 'monthly', amount: 1_500_000 });
  const f = forecast(T, '2026-12', 6);
  expect(f).toMatchObject({ basis: 'targets', spending: 1_500_000, net: -400_000, runOutMonth: '2027-05', debts: null });
  expect((f as { points: ForecastPoint[] }).points.map((p) => p.wallets)).toEqual([1_560_000, 1_160_000, 760_000, 360_000, -40_000, -440_000]);
  expect(forecast(T, '2026-12', 3)).toMatchObject({ runOutMonth: null });
  expect(forecast(withTarget(P, 'rent', { type: 'monthly', amount: 430_000 }), '2026-12', 6)).toMatchObject({ basis: 'history' }); // tie
  expect(forecast(withTarget(P, 'rent', { type: 'monthly', amount: 600_000 }), '2026-12', 6)).toMatchObject({ basis: 'targets', net: 500_000 });
});

test('targetsMonthlyNeed sums every target type and skips hidden categories', () => {
  let X = withTarget(P, 'rent', { type: 'weekly', amount: 25_000, weekday: 4 }); // 125,000
  X = withTarget(X, 'groceries', { type: 'by_date', amount: 700_000, date: '2027-06' }); // ceil(700,000 / 7) = 100,000
  X = withTarget(X, 'loanPay', { type: 'refill', amount: 30_000 }); // 30,000
  X = { ...X, categories: [...X.categories, cat('secret', 'gBills', 9, { hidden: true, target: { type: 'monthly', amount: 9_999_999 } })] };
  expect(targetsMonthlyNeed(X, '2026-12')).toBe(255_000);
});

test('a debt paid off inside the horizon never goes below 0', () => {
  const small = {
    ...P,
    transactions: P.transactions.map((t) => (t.accountId === 'loan' && t.kind === 'adjustment' ? { ...t, amount: -100_000, amountIqd: -100_000 } : t)),
  };
  const f = forecast(small, '2026-12', 6) as Extract<Forecast, { kind: 'ready' }>;
  expect(f.points[0].netWorth).toBe(2_630_000); // owed 10,000 − 30,000 → 0
  expect(f.debts).toEqual({ kind: 'paidOffBy', month: '2027-01' });
});

test('a debt with no payments: Some debts have no payments yet', () => {
  const S = {
    ...P,
    accounts: [...P.accounts, acct('shop', 'liability', 'IQD', { name: 'Shop', sort: 3 })],
    transactions: [...P.transactions, tx({ account: 'shop', cat: null, date: '2026-10-01', iqd: -200_000, kind: 'adjustment' })],
  };
  const f = forecast(S, '2026-12', 6) as Extract<Forecast, { kind: 'ready' }>;
  expect(f.debts).toEqual({ kind: 'someUnpaid' });
  expect(f.points[5].netWorth).toBe(5_050_000);
});

test('needs one full month of history', () => {
  expect(forecast({ ...P, transactions: P.transactions.filter((t) => t.date >= '2026-12') }, '2026-12', 6)).toEqual({ kind: 'needsHistory' });
  expect(forecast({ ...P, transactions: [] }, '2026-12', 6)).toEqual({ kind: 'needsHistory' });
});

test('debtLines: native and IQD owed and average payment', () => {
  expect(debtLines(P, '2026-12')).toEqual([
    { accountId: 'loan', name: 'Ali loan', currency: 'IQD', owed: 910_000, owedIqd: 910_000, payment: 30_000, paymentIqd: 30_000 },
  ]);
  expect(debtLines(F, '2026-12')).toMatchObject([{ accountId: 'loan', owed: 400_000, payment: 0 }]); // Dec payment is not a complete month
});

test('debtLines leaves out debts at zero or in credit', () => {
  const Z = {
    ...P,
    accounts: [...P.accounts, acct('zero', 'liability', 'IQD', { sort: 3 }), acct('credit', 'liability', 'IQD', { sort: 4 })],
    transactions: [...P.transactions, tx({ account: 'credit', cat: null, date: '2026-10-01', iqd: 5_000, kind: 'adjustment' })],
  };
  expect(debtLines(Z, '2026-12').map((d) => d.accountId)).toEqual(['loan']);
});

test('debtLines values USD debts at the current rate (booked IQD without one)', () => {
  const U = {
    ...P,
    accounts: [...P.accounts, acct('usdLoan', 'liability', 'USD', { sort: 3 })],
    transactions: [
      ...P.transactions,
      tx({ account: 'usdLoan', cat: null, date: '2026-10-01', iqd: -550_200, amount: -42_000, rateMilli: 1_310_000, kind: 'adjustment' }),
    ],
  };
  expect(debtLines({ ...U, rates: [rate('USD', 1_320_000)] }, '2026-12')[1]).toMatchObject({ owed: 42_000, owedIqd: 554_400 });
  expect(debtLines(U, '2026-12')[1]).toMatchObject({ owedIqd: 550_200 });
});

test('lastPaymentCategory is the newest payment transfer category', () => {
  expect(lastPaymentCategory(P, 'loan')).toBe('loanPay');
  expect(lastPaymentCategory(F, 'loan')).toBe('carLoan');
  const later = { ...P, transactions: [...P.transactions, ...transfer({ from: 'cash', to: 'loan', date: '2026-12-01', iqd: 10_000, cat: 'rent' })] };
  expect(lastPaymentCategory(later, 'loan')).toBe('rent');
  expect(lastPaymentCategory(P, 'cash')).toBeNull();
});

test('monthLabel', () => {
  expect(monthLabel('2029-07')).toBe('July 2029');
  expect(monthLabel('2027-01')).toBe('January 2027');
});
