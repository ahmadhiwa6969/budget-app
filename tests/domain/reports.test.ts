import { computeBudget } from '../../src/domain/budget';
import { defaultLook } from '../../src/domain/categoryLooks';
import {
  ageOfMoney,
  incomeVsSpending,
  monthReview,
  reviewCardMonth,
  moneyPicture,
  netWorthSeries,
  peopleOweYou,
  periodRange,
  PERIODS,
  spendingByPayee,
  spendingReport,
  youOwe,
  type ReportInput,
} from '../../src/domain/reports';
import { needsCategoryItems } from '../../src/features/accounts/balances';
import type { Payee } from '../../src/domain/types';
import { asg, rate, A, aomBase, F, inc, out, sub, times, transfer, tx, withTransferAndRevaluation, acct, cat, grp, base } from '../support/reportFixtures';

test('budget lines refactor leaves computeBudget unchanged', () => {
  expect(computeBudget(F, '2026-12').readyToAssign).toBe(681_000);
});

test('money picture reconciles: lent person, overspent category, USD wallet, I-owe account', () => {
  const p = moneyPicture(F, '2026-12');
  expect(p.wallets.map((w) => [w.name, w.balance, w.iqd])).toEqual([['Cash', 849_000, 849_000], ['USD', 20_000, 262_000]]);
  expect(p.walletsTotal).toBe(1_111_000);
  expect(p.jobGroups.map((g) => [g.name, g.amount, g.categories.map((c) => [c.name, c.amount])])).toEqual([
    ['Bills', 400_000, [['Rent', 400_000]]], // Dec 0 available + 400,000 assigned to 2027-01
    ['Everyday', -20_000, [['Eating out', -20_000]]], // overspent; Groceries 0 omitted
  ]);
  expect(p.inCategories).toBe(380_000);
  // Money owed is its own line ("Lending in progress"), out of the category groups.
  expect(p.lending).toEqual({ amount: 50_000, people: [{ categoryId: 'ali', name: 'Ali', amount: 50_000 }] }); // repayment sits in the category
  expect(p.givenAJob).toBe(430_000);
  expect(p.readyToAssign).toBe(681_000);
  expect(p.walletsTotal - p.inCategories - p.lending.amount).toBe(p.readyToAssign);
  expect(p.walletsTotal - p.givenAJob).toBe(p.readyToAssign);
  expect(p.peopleOweYou).toBe(150_000);
  expect(p.youOwe).toBe(400_000);
  expect(p.netWorth).toBe(861_000);
});

test('reconcile holds in every month', () => {
  for (const m of ['2026-10', '2026-11', '2026-12', '2027-01']) {
    const p = moneyPicture(F, m);
    expect(p.walletsTotal - p.givenAJob).toBe(p.readyToAssign);
    expect(p.walletsTotal - p.inCategories - p.lending.amount).toBe(p.readyToAssign);
    expect(p.jobGroups.some((g) => g.name === 'Money owed')).toBe(false);
  }
  expect(moneyPicture(F, '2026-11')).toMatchObject({ walletsTotal: 1_450_000, givenAJob: 650_000, readyToAssign: 800_000 });
});

test('reconcile holds with future-dated rows and future assignments', () => {
  const G = { ...F, transactions: [...F.transactions, tx({ account: 'cash', cat: 'groceries', date: '2027-02-01', iqd: -5_000 })] };
  const p = moneyPicture(G, '2026-12');
  expect(p.walletsTotal).toBe(1_111_000);
  expect(p.walletsTotal - p.givenAJob).toBe(p.readyToAssign);
});

test('reconcile holds with a deleted category, hidden category and split remainder', () => {
  const split = tx({ account: 'cash', cat: null, date: '2026-12-09', iqd: -9_000, kind: 'split' });
  const H: ReportInput = {
    ...F,
    categories: [
      ...F.categories.map((c) => (c.id === 'groceries' ? { ...c, hidden: true } : c)),
      cat('old', 'gEveryday', 3, { name: 'Old', deleted: true }),
    ],
    transactions: [...F.transactions, tx({ account: 'cash', cat: 'old', date: '2026-12-08', iqd: -7_000 }), split],
    subtransactions: [sub(split.id, 'eatingOut', -6_000)],
  };
  const p = moneyPicture(H, '2026-12');
  expect(p.walletsTotal).toBe(1_095_000);
  expect(p.walletsTotal - p.givenAJob).toBe(p.readyToAssign);
  expect(p.jobGroups.find((g) => g.name === 'Everyday')!.amount).toBe(-26_000);
});

test('you owe falls back to booked IQD without a rate', () => {
  const withUsdLoan: ReportInput = {
    ...F,
    accounts: [...F.accounts, acct('usdLoan', 'liability', 'USD', { name: 'USD loan', sort: 4 })],
    transactions: [...F.transactions, tx({ account: 'usdLoan', cat: null, date: '2026-12-01', iqd: -65_500, amount: -5000, rateMilli: 1_310_000, kind: 'adjustment' })],
  };
  expect(youOwe({ ...withUsdLoan, rates: [] })).toBe(400_000 + 65_500);
  expect(youOwe(withUsdLoan)).toBe(400_000 + 65_500); // 5000 × 1,310,000 / 100,000 = 65,500 at the rate too
});

test('people owe you is 0 without a Money owed group and signed when over-repaid', () => {
  expect(peopleOweYou({ ...F, groups: F.groups.filter((g) => g.id !== 'gOwed') }, computeBudget(F, '2026-12'))).toBe(0);
  const overRepaid = { ...F, transactions: [...F.transactions, tx({ account: 'cash', cat: 'ali', date: '2026-12-11', iqd: 300_000 })] };
  expect(moneyPicture(overRepaid, '2026-12').peopleOweYou).toBe(-150_000);
});

test('month-end net worth series uses stored IQD', () => {
  const s = netWorthSeries(F, '2026-12', 12);
  expect(s.map((x) => x.month)).toEqual(['2026-01', '2026-02', '2026-03', '2026-04', '2026-05', '2026-06', '2026-07', '2026-08', '2026-09', '2026-10', '2026-11', '2026-12']);
  expect(s.map((x) => x.value)).toEqual([0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 1_150_000, 861_000]);
  expect(s[11].value).toBe(moneyPicture(F, '2026-12').netWorth);
});

test('periods', () => {
  expect(periodRange('this_month', '2026-12')).toEqual({ from: '2026-12', to: '2026-12' });
  expect(periodRange('last_month', '2026-01')).toEqual({ from: '2025-12', to: '2025-12' });
  expect(periodRange('3m', '2026-12')).toEqual({ from: '2026-10', to: '2026-12' });
  expect(periodRange('6m', '2026-02')).toEqual({ from: '2025-09', to: '2026-02' });
  expect(periodRange('12m', '2026-12')).toEqual({ from: '2026-01', to: '2026-12' });
  expect(PERIODS.map((p) => p.label)).toEqual(['This month', 'Last month', '3 months', '6 months', '12 months']);
});

test('spending by group and category: this month and 3 months; lending excluded; liability repayment counts', () => {
  const dec = spendingReport(F, '2026-12', '2026-12');
  expect(dec.total).toBe(520_000);
  expect(dec.groups.map((g) => [g.name, g.amount, g.categories.map((c) => [c.name, c.amount])])).toEqual([
    ['Bills', 500_000, [['Rent', 400_000], ['Car loan', 100_000]]],
    ['Everyday', 20_000, [['Eating out', 20_000]]],
  ]);
  expect(dec.groups[0].color).toBe(defaultLook('Rent', 'Bills').color); // first category's colour
  const q = spendingReport(F, '2026-10', '2026-12');
  expect(q.total).toBe(870_000);
  expect(q.groups.map((g) => [g.name, g.amount])).toEqual([['Bills', 500_000], ['Everyday', 370_000]]);
});

test('spending rules: refunds net, ≤ 0 omitted, hidden counts, deleted / transfers / revaluation / RTA ignored', () => {
  const S: ReportInput = {
    accounts: [acct('cash', 'cash', 'IQD', { sort: 1 }), acct('card', 'card', 'IQD', { sort: 2 })],
    groups: [grp('gFun', 'Fun', 1), grp('gSocial', 'Social', 2), grp('gSystem', 'System', 9)],
    categories: [
      cat('rta', 'gSystem', 0, { systemKey: 'rta' }),
      cat('fx', 'gSystem', 1, { systemKey: 'fx_rate_change' }),
      cat('hobbies', 'gFun', 1, { name: 'Hobbies' }),
      cat('travel', 'gFun', 2, { name: 'Travel' }),
      cat('entertainment', 'gFun', 3, { name: 'Entertainment', hidden: true }),
      cat('gifts', 'gSocial', 1, { name: 'Gifts' }),
    ],
    transactions: [
      tx({ account: 'cash', cat: 'hobbies', date: '2026-12-01', iqd: -10_000 }),
      tx({ account: 'cash', cat: 'hobbies', date: '2026-12-02', iqd: 15_000 }),
      tx({ account: 'cash', cat: 'travel', date: '2026-12-03', iqd: -8_000 }),
      tx({ account: 'cash', cat: 'travel', date: '2026-12-04', iqd: -1_000, kind: 'adjustment' }),
      tx({ account: 'cash', cat: 'entertainment', date: '2026-12-05', iqd: -2_000 }),
      tx({ account: 'cash', cat: 'gifts', date: '2026-12-06', iqd: 3_000 }),
      tx({ account: 'cash', cat: 'travel', date: '2026-12-07', iqd: -99_999, deleted: true }),
      ...transfer({ from: 'cash', to: 'card', date: '2026-12-08', iqd: 40_000, cat: 'hobbies' }),
      tx({ account: 'cash', cat: 'fx', date: '2026-12-09', iqd: 7_000, amount: 0, kind: 'revaluation' }),
      tx({ account: 'cash', cat: 'rta', date: '2026-12-10', iqd: 500_000 }),
    ],
    subtransactions: [],
    assignments: [],
    rates: [],
  };
  const r = spendingReport(S, '2026-12', '2026-12');
  expect(r.groups.map((g) => [g.name, g.amount, g.categories.map((c) => c.name)])).toEqual([['Fun', 11_000, ['Travel', 'Entertainment']]]);
  expect(r.total).toBe(11_000);
});

test('income vs spending: last 6 months, averages from the first active month', () => {
  const r = incomeVsSpending(F, '2026-12', 6);
  expect(r.months.map((m) => m.month)).toEqual(['2026-07', '2026-08', '2026-09', '2026-10', '2026-11', '2026-12']);
  expect(r.months.slice(4)).toEqual([
    { month: '2026-11', income: 2_000_000, spending: 350_000 },
    { month: '2026-12', income: 131_000, spending: 520_000 },
  ]);
  expect(r).toMatchObject({ avgIncome: 1_065_500, avgSpending: 435_000, difference: 630_500 });
});

test('income counts only normal RTA inflows', () => {
  const split = tx({ account: 'cash', cat: null, date: '2026-12-06', iqd: 20_000, kind: 'split' });
  const I: ReportInput = {
    ...F,
    transactions: [
      tx({ account: 'cash', cat: 'rta', date: '2026-12-01', iqd: 500_000, kind: 'adjustment' }),
      tx({ account: 'cash', cat: 'rta', date: '2026-12-02', iqd: 300_000 }),
      ...transfer({ from: 'loan', to: 'cash', date: '2026-12-03', iqd: 100_000 }).map((t) => (t.accountId === 'cash' ? { ...t, categoryId: 'rta' } : t)),
      tx({ account: 'cash', cat: 'fx', date: '2026-12-04', iqd: 7_000, amount: 0, kind: 'revaluation' }),
      split,
      tx({ account: 'cash', cat: null, date: '2026-12-07', iqd: 9_000 }),
    ],
    subtransactions: [sub(split.id, 'rta', 20_000)],
    assignments: [],
  };
  expect(incomeVsSpending(I, '2026-12', 6).months[5].income).toBe(320_000);
});

test('age of money: FIFO, weighted, last 10 outflows', () => {
  // −60,000 on 03-21: 30k@20d + 30k@10d = 15; nine × −5,000 on 03-30 from the 03-11 inflow, 19 days each.
  // Mean (15 + 9×19)/10 = 18.6.
  expect(ageOfMoney(A, '2026-12-12')).toBe(19);
  expect(ageOfMoney(withTransferAndRevaluation(A), '2026-12-12')).toBe(19);
});

test('age of money uses only the last 10 outflows', () => {
  const B = aomBase([inc('2026-01-01', 1_000_000), out('2026-01-02', 1_000), ...times(10, () => out('2026-01-31', 1_000))]);
  expect(ageOfMoney(B, '2026-12-12')).toBe(30);
});

test('age of money: fewer than 10 outflows, or no inflows → null', () => {
  const nineOutflows = aomBase([inc('2026-01-01', 100_000), ...times(9, () => out('2026-01-31', 1_000))]);
  const tenOutflowsNoInflow = aomBase(times(10, () => out('2026-01-31', 1_000)));
  expect(ageOfMoney(nineOutflows, '2026-12-12')).toBeNull();
  expect(ageOfMoney(tenOutflowsNoInflow, '2026-12-12')).toBeNull();
});

test('empty input gives zeros and null age', () => {
  const E = { accounts: [], groups: [], categories: [], transactions: [], subtransactions: [], assignments: [], rates: [] };
  expect(moneyPicture(E, '2026-12')).toMatchObject({ walletsTotal: 0, givenAJob: 0, readyToAssign: 0, netWorth: 0 });
  expect(spendingReport(E, '2026-12', '2026-12')).toEqual({ total: 0, groups: [] });
  expect(incomeVsSpending(E, '2026-12', 6)).toMatchObject({ avgIncome: 0, avgSpending: 0, difference: 0 });
  expect(ageOfMoney(E, '2026-12-12')).toBeNull();
});

test('spendingByPayee: spending lines by payee, refunds net, Money owed and income out, top N', () => {
  const payees: Payee[] = [
    { ...base, id: 'p1', name: 'Hiwa Market', defaultCategoryId: null },
    { ...base, id: 'p2', name: 'مطعم الأصدقاء', defaultCategoryId: null },
    { ...base, id: 'p3', name: 'Employer', defaultCategoryId: null },
  ];
  const split = tx({ account: 'cash', cat: null, date: '2026-12-08', iqd: -30_000, kind: 'split' });
  const input: ReportInput = {
    ...F,
    transactions: [
      tx({ account: 'cash', cat: 'groceries', date: '2026-12-01', iqd: -25_000, payee: 'p1' }),
      tx({ account: 'cash', cat: 'groceries', date: '2026-12-02', iqd: 5_000, payee: 'p1' }),
      tx({ account: 'cash', cat: 'eatingOut', date: '2026-12-03', iqd: -16_375, payee: 'p2' }),
      tx({ account: 'cash', cat: 'rent', date: '2026-12-04', iqd: -400_000 }),
      split,
      tx({ account: 'cash', cat: 'ali', date: '2026-12-05', iqd: -7_000, payee: 'p1' }),
      tx({ account: 'cash', cat: 'rta', date: '2026-12-06', iqd: 1_000_000, payee: 'p3' }),
      tx({ account: 'cash', cat: 'groceries', date: '2026-11-30', iqd: -9_999, payee: 'p2' }),
    ],
    subtransactions: [sub(split.id, 'groceries', -30_000)],
  };
  const r = spendingByPayee(input, payees, '2026-12', '2026-12');
  expect(r.payees).toEqual([
    { payeeId: 'p1', name: 'Hiwa Market', amount: 20_000 },
    { payeeId: 'p2', name: 'مطعم الأصدقاء', amount: 16_375 },
  ]);
  expect(r.noPayee).toBe(430_000);
  expect(spendingByPayee(input, payees, '2026-12', '2026-12', 1).payees).toHaveLength(1);
});

describe('month review', () => {
  const pay = (id: string, name: string): Payee => ({ ...base, id, name, defaultCategoryId: null });
  const payees = [pay('pS', 'Salary Co'), pay('pH', 'Hiwa Market'), pay('pE', 'Earthlink'), pay('pC', 'City Center')];
  const R: ReportInput = {
    accounts: [acct('cash', 'cash', 'IQD'), acct('usd', 'wallet', 'USD')],
    groups: [grp('gS', 'System', 9), grp('gE', 'Everyday', 1), grp('gB', 'Bills', 2), grp('gM', 'Money owed', 3)],
    categories: [
      cat('rta', 'gS', 0, { systemKey: 'rta' }),
      cat('groc', 'gE', 1, { name: 'Groceries' }),
      cat('fuel', 'gE', 2, { name: 'Fuel' }),
      cat('travel', 'gE', 3, { name: 'Travel' }),
      cat('rent', 'gB', 1, { name: 'Rent' }),
      cat('net', 'gB', 2, { name: 'Internet' }),
      cat('lent', 'gM', 1, { name: 'Lent to Ali' }),
    ],
    transactions: [
      tx({ account: 'cash', cat: 'rta', date: '2026-10-01', iqd: 1_000_000, payee: 'pS' }),
      tx({ account: 'cash', cat: 'groc', date: '2026-10-05', iqd: -200_000, payee: 'pH' }),
      tx({ account: 'cash', cat: 'fuel', date: '2026-10-06', iqd: -50_000 }),
      tx({ account: 'cash', cat: 'rent', date: '2026-10-01', iqd: -400_000 }),
      tx({ account: 'cash', cat: 'net', date: '2026-10-08', iqd: -35_000, payee: 'pE' }),
      tx({ account: 'cash', cat: 'rta', date: '2026-11-01', iqd: 1_000_000, payee: 'pS' }),
      tx({ id: 'n2', account: 'cash', cat: 'groc', date: '2026-11-05', iqd: -180_000, payee: 'pH' }),
      tx({ account: 'cash', cat: 'groc', date: '2026-11-20', iqd: -100_000, payee: 'pH' }),
      tx({ account: 'cash', cat: 'groc', date: '2026-11-22', iqd: 20_000, payee: 'pH' }),
      tx({ account: 'cash', cat: 'fuel', date: '2026-11-06', iqd: -20_000 }),
      tx({ id: 'n1', account: 'cash', cat: 'rent', date: '2026-11-01', iqd: -400_000 }),
      tx({ account: 'cash', cat: 'net', date: '2026-11-08', iqd: -35_000, payee: 'pE' }),
      tx({ id: 'n6', account: 'usd', cat: 'travel', date: '2026-11-12', amount: -10_000, iqd: -131_000, rateMilli: 1_310_000, payee: 'pC' }),
      tx({ account: 'cash', cat: 'lent', date: '2026-11-15', iqd: -50_000 }),
    ],
    subtransactions: [],
    assignments: [asg('groc', '2026-11', 200_000), asg('fuel', '2026-11', 50_000), asg('rent', '2026-11', 400_000), asg('net', '2026-11', 35_000)],
    rates: [rate('USD', 1_310_000)],
  };

  test('totals, changes, overspent, biggest, new payees, RTA', () => {
    const r = monthReview(R, payees, '2026-11', '2026-12');
    expect(r).toMatchObject({ month: '2026-11', previous: '2026-10', empty: false, income: 1_000_000, spending: 846_000, net: 154_000, planned: true, leftover: 630_000, readyToAssignNow: 389_000 });
    expect(r.increases).toEqual([
      { categoryId: 'travel', name: 'Travel', thisMonth: 131_000, lastMonth: 0, change: 131_000, pct: null },
      { categoryId: 'groc', name: 'Groceries', thisMonth: 260_000, lastMonth: 200_000, change: 60_000, pct: 30 },
    ]);
    expect(r.decreases).toEqual([{ categoryId: 'fuel', name: 'Fuel', thisMonth: 20_000, lastMonth: 50_000, change: -30_000, pct: -60 }]);
    expect(r.overspent).toEqual([{ categoryId: 'travel', name: 'Travel', amount: 131_000 }, { categoryId: 'groc', name: 'Groceries', amount: 60_000 }]);
    expect(r.biggest).toEqual([
      { transactionId: 'n1', date: '2026-11-01', label: 'Rent', amountIqd: 400_000, amount: 400_000, currency: 'IQD' },
      { transactionId: 'n2', date: '2026-11-05', label: 'Hiwa Market', amountIqd: 180_000, amount: 180_000, currency: 'IQD' },
      { transactionId: 'n6', date: '2026-11-12', label: 'City Center', amountIqd: 131_000, amount: 10_000, currency: 'USD' },
    ]);
    expect(r.newPayees).toEqual([{ payeeId: 'pC', name: 'City Center', firstDate: '2026-11-12', net: -131_000 }]);
  });

  test('a month with no assignments is unplanned; changes cap at 3', () => {
    const r = monthReview(R, payees, '2026-10', '2026-12');
    expect(r.planned).toBe(false);
    expect(r.overspent).toEqual([]);
    expect(r.increases.map((c) => [c.categoryId, c.change, c.pct])).toEqual([['rent', 400_000, null], ['groc', 200_000, null], ['fuel', 50_000, null]]);
    expect(r.newPayees.map((p) => p.payeeId)).toEqual(['pS', 'pH', 'pE']);
  });

  test('empty month', () => {
    expect(monthReview(R, payees, '2026-09', '2026-12')).toMatchObject({ empty: true, income: 0, spending: 0, net: 0, increases: [], biggest: [], newPayees: [] });
  });

  test('matches spendingReport and computeBudget', () => {
    const r = monthReview(R, payees, '2026-11', '2026-12');
    expect(r.spending).toBe(spendingReport(R, '2026-11', '2026-11').total);
    expect(r.leftover).toBe(computeBudget(R, '2026-11').readyToAssign);
    expect(r.readyToAssignNow).toBe(computeBudget(R, '2026-12').readyToAssign);
  });

  test('what has no category yet, spent and received apart, and with Ready to Assign it adds up', () => {
    expect(monthReview(R, payees, '2026-11', '2026-12').uncategorised).toEqual({ spent: 0, received: 0 });
    const more: ReportInput = {
      ...R,
      transactions: [
        ...R.transactions,
        tx({ account: 'cash', cat: null, date: '2026-11-07', iqd: -25_000 }),
        tx({ account: 'cash', cat: 'gone', date: '2026-11-08', iqd: -5_000 }), // its category was deleted
        tx({ account: 'cash', cat: null, date: '2026-11-09', iqd: 30_000 }),
        tx({ account: 'cash', cat: null, date: '2026-10-09', iqd: -1_000 }), // another month
        tx({ account: 'cash', cat: null, date: '2026-11-10', iqd: -400, kind: 'adjustment' }), // needs none
      ],
    };
    const r = monthReview(more, payees, '2026-11', '2026-12');
    expect(r.uncategorised).toEqual({ spent: 30_000, received: 30_000 });
    // They cancel out on the Plan, and are still there.
    expect(computeBudget(more, '2026-11').needsCategory).toBe(0);
  });

  test('what has no category yet: the same money on the card, on Plan and in the list it leads to', () => {
    const part = (transactionId: string, cat: string, iqd: number, deleted = false) => ({ ...sub(transactionId, cat, iqd), deleted });
    const split = (id: string, iqd: number, o: object = {}) => tx({ id, account: 'cash', cat: null, date: '2026-11-07', iqd, kind: 'split', ...o });
    const more: ReportInput = {
      ...R,
      accounts: [...R.accounts, acct('ali', 'liability', 'IQD')],
      transactions: [
        ...R.transactions,
        split('rest', -10_000), // 3,000 of it on no part
        split('gone', -9_000), // 4,000 on a category that was deleted
        split('both', -8_000), // 1,000 and 2,000
        split('whole', -7_000),
        split('refund', 6_000), // 6,500 too much on its part, so 500 the other way
        { ...split('dead', -5_000), deleted: true },
        split('off', -4_000, { account: 'ali' }), // that account is not in the budget
        tx({ id: 'plain', account: 'cash', cat: null, date: '2026-11-08', iqd: -600 }),
        { ...tx({ id: 'plain-dead', account: 'cash', cat: null, date: '2026-11-08', iqd: -601 }), deleted: true },
        tx({ id: 'on-ali', account: 'ali', cat: null, date: '2026-11-08', iqd: -602 }),
        { ...tx({ id: 'repaid', account: 'cash', cat: null, date: '2026-11-09', iqd: -50, kind: 'transfer' }), transferAccountId: 'ali' },
        { ...tx({ id: 'repaid-2', account: 'ali', cat: null, date: '2026-11-09', iqd: 50, kind: 'transfer' }), transferAccountId: 'cash' },
        { ...tx({ id: 'moved', account: 'cash', cat: null, date: '2026-11-09', iqd: -70, kind: 'transfer' }), transferAccountId: 'usd' },
        tx({ id: 'fixed', account: 'cash', cat: 'gone', date: '2026-11-10', iqd: -9, kind: 'adjustment' }),
      ],
      subtransactions: [
        part('rest', 'groc', -7_000), part('rest', 'fuel', -3_000, true),
        part('gone', 'groc', -5_000), part('gone', 'no-such', -4_000),
        part('both', 'groc', -5_000), part('both', 'no-such', -1_000),
        part('whole', 'groc', -7_000),
        part('refund', 'groc', 6_500),
        part('dead', 'no-such', -5_000),
        part('off', 'no-such', -4_000),
      ],
    };
    const { spent, received } = monthReview(more, payees, '2026-11', '2026-12').uncategorised;
    expect({ spent, received }).toEqual({ spent: 3_000 + 4_000 + 3_000 + 500 + 600 + 50 + 9, received: 0 });
    expect(received - spent).toBe(computeBudget(more, '2026-11').needsCategory);
    const list = needsCategoryItems({ ...more, payees });
    expect(list.map((i) => i.tx.id).sort()).toEqual(['both', 'fixed', 'gone', 'plain', 'refund', 'repaid', 'rest']);
    expect(list.reduce((n, i) => n + i.withoutCategoryIqd, 0)).toBe(received - spent);
    expect(Object.fromEntries(list.map((i) => [i.tx.id, i.label]))).toMatchObject({ rest: 'IQD 3,000 needs a category', both: 'IQD 3,000 needs a category', plain: 'Needs a category', fixed: 'Needs a category' });
    expect(list.every((i) => i.needsCategory)).toBe(true);
  });

  test('a split parent is one biggest row labelled Split', () => {
    const parent = tx({ id: 'sp', account: 'cash', cat: null, date: '2026-11-25', iqd: -500_000, kind: 'split' });
    const split: ReportInput = {
      ...R,
      transactions: [...R.transactions, parent],
      subtransactions: [sub('sp', 'groc', -300_000), sub('sp', 'fuel', -200_000)],
    };
    const r = monthReview(split, payees, '2026-11', '2026-12');
    expect(r.biggest[0]).toEqual({ transactionId: 'sp', date: '2026-11-25', label: 'Split', amountIqd: 500_000, amount: 500_000, currency: 'IQD' });
    expect(r.biggest.filter((b) => b.transactionId === 'sp')).toHaveLength(1);
  });

  test('reviewCardMonth: days 1-7, not handled, data in or before last month', () => {
    expect(reviewCardMonth('2026-12-03', null, '2026-10')).toBe('2026-11');
    expect(reviewCardMonth('2026-12-07', null, '2026-10')).toBe('2026-11');
    expect(reviewCardMonth('2026-12-08', null, '2026-10')).toBeNull();
    expect(reviewCardMonth('2026-12-03', '2026-11', '2026-10')).toBeNull();
    expect(reviewCardMonth('2026-12-03', null, '2026-12')).toBeNull();
    expect(reviewCardMonth('2026-12-03', null, null)).toBeNull();
    expect(reviewCardMonth('2027-01-01', '2026-11', '2026-10')).toBe('2026-12');
  });
});
