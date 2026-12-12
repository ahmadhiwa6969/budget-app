import { computeBudget } from '../../src/domain/budget';
import { defaultLook } from '../../src/domain/categoryLooks';
import type { CurrencyCode } from '../../src/domain/currency';
import {
  ageOfMoney,
  incomeVsSpending,
  moneyPicture,
  netWorthSeries,
  peopleOweYou,
  periodRange,
  PERIODS,
  spendingReport,
  youOwe,
  type ReportInput,
} from '../../src/domain/reports';
import type { Account, Assignment, Category, CategoryGroup, RateEntry, Subtransaction, Transaction } from '../../src/domain/types';

const base = { budgetId: 'b', updatedAt: '2026-01-01T00:00:00.000Z', deleted: false };
const grp = (id: string, name: string, sort: number): CategoryGroup => ({ ...base, id, name, sort, hidden: false });
const cat = (id: string, groupId: string, sort: number, extra: Partial<Category> = {}): Category => ({
  ...base, id, groupId, name: id, sort, hidden: false, icon: null, color: null, systemKey: null, target: null, ...extra,
});
const acct = (id: string, type: Account['type'], currency: CurrencyCode, extra: Partial<Account> = {}): Account => ({
  ...base, id, name: id, type, currency, closed: false, sort: 0, icon: null, ...extra,
});
let n = 0;
const tx = (o: {
  account: string; cat: string | null; date: string; iqd: number; amount?: number; rateMilli?: number;
  kind?: Transaction['kind']; peerAccount?: string; deleted?: boolean; id?: string; time?: string;
}): Transaction => ({
  ...base, id: o.id ?? `t${String(n++).padStart(4, '0')}`, accountId: o.account, date: o.date, time: o.time ?? null,
  amount: o.amount ?? o.iqd, amountIqd: o.iqd, rateMilli: o.rateMilli ?? 1000, payeeId: null, categoryId: o.cat, name: null,
  kind: o.kind ?? 'normal', transferPeerId: null, transferAccountId: o.peerAccount ?? null, cleared: 'uncleared',
  approved: true, categorySource: 'manual', flag: null, deleted: o.deleted ?? false,
});
const sub = (txId: string, c: string, iqd: number): Subtransaction => ({
  ...base, id: `s${n++}`, transactionId: txId, categoryId: c, amount: iqd, amountIqd: iqd, name: null,
});
const asg = (c: string, month: string, iqd: number): Assignment => ({ ...base, id: `a${n++}`, categoryId: c, month, amountIqd: iqd });
const rate = (currency: CurrencyCode, rateMilli: number): RateEntry => ({
  ...base, id: `r${n++}`, currency, rateMilli, source: 'live', effectiveAt: '2026-12-01T00:00:00.000Z', cleared: false,
});

/** A transfer as its two rows: `from` loses `iqd`, `to` gains it (in `toAmount` native units). */
const transfer = (o: { from: string; to: string; date: string; iqd: number; toAmount?: number; cat?: string | null; toRateMilli?: number }) => [
  tx({ account: o.from, cat: o.cat ?? null, date: o.date, iqd: -o.iqd, kind: 'transfer', peerAccount: o.to }),
  tx({ account: o.to, cat: null, date: o.date, iqd: o.iqd, amount: o.toAmount ?? o.iqd, rateMilli: o.toRateMilli ?? 1000, kind: 'transfer', peerAccount: o.from }),
];

// ---- Shared fixture F (current month 2026-12) ----
const F: ReportInput = {
  accounts: [
    acct('cash', 'cash', 'IQD', { name: 'Cash', sort: 1 }),
    acct('usd', 'wallet', 'USD', { name: 'USD', sort: 2 }),
    acct('loan', 'liability', 'IQD', { name: 'Loan', sort: 3 }),
  ],
  groups: [grp('gBills', 'Bills', 1), grp('gEveryday', 'Everyday', 2), grp('gOwed', 'Money owed', 3), grp('gSystem', 'System', 9)],
  categories: [
    cat('rta', 'gSystem', 0, { systemKey: 'rta', name: 'Ready to Assign' }),
    cat('fx', 'gSystem', 1, { systemKey: 'fx_rate_change', name: 'FX rate change' }),
    cat('rent', 'gBills', 1, { name: 'Rent' }),
    cat('carLoan', 'gBills', 2, { name: 'Car loan' }),
    cat('groceries', 'gEveryday', 1, { name: 'Groceries' }),
    cat('eatingOut', 'gEveryday', 2, { name: 'Eating out' }),
    cat('ali', 'gOwed', 1, { name: 'Lent to Ali' }),
  ],
  transactions: [
    tx({ account: 'cash', cat: 'rta', date: '2026-11-01', iqd: 2_000_000 }),
    tx({ account: 'cash', cat: 'groceries', date: '2026-11-03', iqd: -350_000 }),
    tx({ account: 'cash', cat: 'ali', date: '2026-11-10', iqd: -200_000 }),
    tx({ account: 'loan', cat: null, date: '2026-11-01', iqd: -500_000, kind: 'adjustment' }),
    tx({ account: 'usd', cat: 'rta', date: '2026-12-02', iqd: 131_000, amount: 10000, rateMilli: 1_310_000 }),
    ...transfer({ from: 'cash', to: 'usd', date: '2026-12-03', iqd: 131_000, toAmount: 10000, toRateMilli: 1_310_000 }),
    tx({ account: 'cash', cat: 'ali', date: '2026-12-05', iqd: 50_000 }),
    tx({ account: 'cash', cat: 'eatingOut', date: '2026-12-06', iqd: -20_000 }),
    tx({ account: 'cash', cat: 'rent', date: '2026-12-07', iqd: -400_000 }),
    ...transfer({ from: 'cash', to: 'loan', date: '2026-12-10', iqd: 100_000, cat: 'carLoan' }),
  ],
  subtransactions: [],
  assignments: [asg('groceries', '2026-11', 300_000), asg('rent', '2026-12', 400_000), asg('carLoan', '2026-12', 100_000), asg('rent', '2027-01', 400_000)],
  rates: [rate('USD', 1_310_000)],
};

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
    ['Money owed', 50_000, [['Lent to Ali', 50_000]]], // repayment sits in the category
  ]);
  expect(p.givenAJob).toBe(430_000);
  expect(p.readyToAssign).toBe(681_000);
  expect(p.walletsTotal - p.givenAJob).toBe(p.readyToAssign);
  expect(p.peopleOweYou).toBe(150_000);
  expect(p.youOwe).toBe(400_000);
  expect(p.netWorth).toBe(861_000);
});

test('reconcile holds in every month', () => {
  for (const m of ['2026-10', '2026-11', '2026-12', '2027-01']) {
    const p = moneyPicture(F, m);
    expect(p.walletsTotal - p.givenAJob).toBe(p.readyToAssign);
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

// ---- Age of Money ----
const aomBase = (transactions: Transaction[]): ReportInput => ({
  accounts: [acct('cash', 'cash', 'IQD', { sort: 1 }), acct('card', 'card', 'IQD', { sort: 2 }), acct('usd', 'wallet', 'USD', { sort: 3 })],
  groups: [grp('gSystem', 'System', 9), grp('gEveryday', 'Everyday', 1)],
  categories: [cat('rta', 'gSystem', 0, { systemKey: 'rta' }), cat('fx', 'gSystem', 1, { systemKey: 'fx_rate_change' }), cat('groceries', 'gEveryday', 1)],
  transactions,
  subtransactions: [],
  assignments: [],
  rates: [],
});
const times = (k: number, make: () => Transaction) => Array.from({ length: k }, make);
const out = (date: string, iqd: number) => tx({ account: 'cash', cat: 'groceries', date, iqd: -iqd });
const inc = (date: string, iqd: number) => tx({ account: 'cash', cat: 'rta', date, iqd });

const A = aomBase([inc('2026-03-01', 30_000), inc('2026-03-11', 100_000), out('2026-03-21', 60_000), ...times(9, () => out('2026-03-30', 5_000))]);
const withTransferAndRevaluation = (x: ReportInput): ReportInput => ({
  ...x,
  transactions: [
    ...x.transactions,
    ...transfer({ from: 'cash', to: 'card', date: '2026-03-25', iqd: 10_000 }),
    tx({ account: 'usd', cat: 'fx', date: '2026-03-26', iqd: 7_000, amount: 0, kind: 'revaluation' }),
    tx({ account: 'usd', cat: 'fx', date: '2026-03-27', iqd: -7_000, amount: 0, kind: 'revaluation' }),
  ],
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
