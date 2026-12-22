import { computeBudget, forEachBudgetLine, type BudgetLine } from '../../src/domain/budget';
import type { Account, Assignment, Category, Subtransaction, Transaction } from '../../src/domain/types';

const base = { budgetId: 'b', updatedAt: '2026-01-01T00:00:00.000Z', deleted: false };
const cat = (id: string, systemKey: Category['systemKey'] = null, extra: Partial<Category> = {}): Category => ({
  ...base, id, groupId: 'g', name: id, sort: 0, hidden: false, icon: null, color: null, systemKey, target: null, ...extra,
});
let n = 0;
const tx = (o: { cat: string | null; date: string; iqd: number; kind?: Transaction['kind']; deleted?: boolean; id?: string; account?: string; peerAccount?: string }): Transaction => ({
  ...base, id: o.id ?? `t${n++}`, accountId: o.account ?? 'a', date: o.date, time: null, amount: o.iqd, amountIqd: o.iqd, rateMilli: 1000,
  payeeId: null, categoryId: o.cat, name: null, kind: o.kind ?? 'normal', transferPeerId: null, transferAccountId: o.peerAccount ?? null,
  cleared: 'uncleared', approved: true, categorySource: 'manual', flag: null, scheduleId: null, deleted: o.deleted ?? false,
});
const sub = (txId: string, c: string, iqd: number, deleted = false): Subtransaction => ({
  ...base, id: `s${n++}`, transactionId: txId, categoryId: c, amount: iqd, amountIqd: iqd, name: null, deleted,
});
const asg = (c: string, month: string, iqd: number): Assignment => ({ ...base, id: `a${n++}`, categoryId: c, month, amountIqd: iqd });

const rta = cat('rta', 'rta');
const groceries = cat('groceries');
const eatingOut = cat('eatingOut');
const empty = { accounts: [] as Account[], categories: [rta, groceries, eatingOut], transactions: [], subtransactions: [], assignments: [] };

test('income, assignment, spending in one month', () => {
  const v = computeBudget({ accounts: [], categories: [rta, groceries], transactions: [tx({ cat: 'rta', date: '2026-12-01', iqd: 1000000 }), tx({ cat: 'groceries', date: '2026-12-05', iqd: -147500 })], subtransactions: [], assignments: [asg('groceries', '2026-12', 330000)] }, '2026-12');
  expect(v.readyToAssign).toBe(670000);
  expect(v.rows.groceries).toEqual({ assigned: 330000, activity: -147500, available: 182500, carried: 0 });
  expect(v.rows.rta).toBeUndefined();
});

test('positive available carries; overspending hits next month RTA', () => {
  // Nov: income 100k; assign groceries 40k, eatingOut 50k; spend groceries 20k, eatingOut 68k.
  // Nov available: groceries 20k, eatingOut -18k. RTA(Nov)=100k-90k-0=10k.
  // Dec: no data. RTA(Dec)=100k-90k+(-18k)=-8k. groceries carried 20k, eatingOut carried 0.
  const data = { ...empty,
    transactions: [tx({ cat: 'rta', date: '2026-11-01', iqd: 100000 }), tx({ cat: 'groceries', date: '2026-11-03', iqd: -20000 }), tx({ cat: 'eatingOut', date: '2026-11-04', iqd: -68000 })],
    assignments: [asg('groceries', '2026-11', 40000), asg('eatingOut', '2026-11', 50000)] };
  expect(computeBudget(data, '2026-11').readyToAssign).toBe(10000);
  const v = computeBudget(data, '2026-12');
  expect(v.rows.eatingOut.carried).toBe(0);
  expect(v.rows.eatingOut.available).toBe(0);
  expect(v.rows.groceries.carried).toBe(20000);
  expect(v.rows.groceries.available).toBe(20000);
  expect(v.overspentLastMonth).toBe(-18000);
  expect(v.readyToAssign).toBe(-8000);
});

test('future assignment reduces current RTA but not available', () => {
  // income 500k Dec, assign 100k in 2027-01 -> RTA(Dec)=500k-100k=400k
  const data = { ...empty, transactions: [tx({ cat: 'rta', date: '2026-12-01', iqd: 500000 })], assignments: [asg('groceries', '2027-01', 100000)] };
  const v = computeBudget(data, '2026-12');
  expect(v.readyToAssign).toBe(400000);
  expect(v.rows.groceries).toEqual({ assigned: 0, activity: 0, available: 0, carried: 0 });
});

test('split lines hit each category; transfers ignored', () => {
  const parent = tx({ cat: null, date: '2026-12-02', iqd: -9000, kind: 'split', id: 'p' });
  const data = { ...empty,
    transactions: [parent, tx({ cat: 'groceries', date: '2026-12-02', iqd: -1, kind: 'transfer' }), tx({ cat: 'rta', date: '2026-12-01', iqd: 20000 })],
    subtransactions: [sub('p', 'groceries', -6000), sub('p', 'eatingOut', -3000), sub('p', 'eatingOut', -500, true)],
  };
  const v = computeBudget(data, '2026-12');
  expect(v.rows.groceries.activity).toBe(-6000);
  expect(v.rows.eatingOut.activity).toBe(-3000);
  expect(v.needsCategory).toBe(0);
  expect(v.readyToAssign).toBe(20000);
});

test('budget lines carry the parent transactionId, split subs and remainder included', () => {
  const parent = tx({ cat: null, date: '2026-12-02', iqd: -9000, kind: 'split', id: 'p' });
  const plain = tx({ cat: 'groceries', date: '2026-12-03', iqd: -100, id: 'q' });
  const data = { ...empty, transactions: [parent, plain], subtransactions: [sub('p', 'groceries', -6000), sub('p', 'eatingOut', -2000)] };
  const lines: BudgetLine[] = [];
  forEachBudgetLine(data, (l) => lines.push(l));
  expect(lines.map((l) => [l.transactionId, l.categoryId, l.amountIqd])).toEqual([
    ['q', 'groceries', -100],
    ['p', 'groceries', -6000],
    ['p', 'eatingOut', -2000],
    ['p', null, -1000],
  ]);
});

test('subtransactions of a deleted parent and deleted transactions are ignored', () => {
  const p = tx({ cat: null, date: '2026-12-02', iqd: -9000, kind: 'split', id: 'p', deleted: true });
  const v = computeBudget({ ...empty, transactions: [p, tx({ cat: 'groceries', date: '2026-12-03', iqd: -5, deleted: true })], subtransactions: [sub('p', 'groceries', -9000)] }, '2026-12');
  expect(v.rows.groceries.activity).toBe(0);
});

test('uncategorised outflow reduces RTA and shows in needsCategory', () => {
  const v = computeBudget({ ...empty, transactions: [tx({ cat: null, date: '2026-12-02', iqd: -5000 })] }, '2026-12');
  expect(v.needsCategory).toBe(-5000);
  expect(v.readyToAssign).toBe(-5000);
});

test('adjustment/revaluation with null category and fx_rate_change count as RTA inflow', () => {
  const fx = cat('fx', 'fx_rate_change');
  const v = computeBudget({ ...empty, categories: [...empty.categories, fx], transactions: [
    tx({ cat: null, date: '2026-12-01', iqd: 3000, kind: 'adjustment' }),
    tx({ cat: null, date: '2026-12-01', iqd: -1000, kind: 'revaluation' }),
    tx({ cat: 'fx', date: '2026-12-01', iqd: 500 }),
  ] }, '2026-12');
  expect(v.readyToAssign).toBe(2500);
  expect(v.needsCategory).toBe(0);
  expect(v.rows.fx).toBeUndefined();
});

test('back-dated edit ripples forward', () => {
  // Oct: income 100k, assign 50k, spend 10k -> avail 40k. Dec avail carries 40k.
  const mk = (spend: number) => ({ ...empty,
    transactions: [tx({ cat: 'rta', date: '2026-10-01', iqd: 100000 }), tx({ cat: 'groceries', date: '2026-10-05', iqd: spend })],
    assignments: [asg('groceries', '2026-10', 50000)] });
  const a = computeBudget(mk(-10000), '2026-12');
  const b = computeBudget(mk(-30000), '2026-12');
  expect(a.rows.groceries.available).toBe(40000);
  expect(b.rows.groceries.available).toBe(20000);
  expect(a.readyToAssign).toBe(50000);
  expect(b.readyToAssign).toBe(50000); // not overspent, so RTA unchanged
  // overspend case: spend 70k -> avail -20k in Oct; Dec RTA = 50k - 20k
  const c = computeBudget(mk(-70000), '2026-12');
  expect(c.rows.groceries.available).toBe(0);
  expect(c.readyToAssign).toBe(30000);
});

test('hidden and bank_fees categories appear in rows; month before data gives zeros', () => {
  const hid = cat('old', null, { hidden: true });
  const fees = cat('fees', 'bank_fees');
  const data = { ...empty, categories: [...empty.categories, hid, fees], transactions: [tx({ cat: 'rta', date: '2026-12-01', iqd: 100 })] };
  const v = computeBudget(data, '2026-12');
  expect(Object.keys(v.rows).sort()).toEqual(['eatingOut', 'fees', 'groceries', 'old']);
  const z = computeBudget({ ...data, assignments: [asg('groceries', '2027-01', 5)] }, '2026-06');
  expect(z.readyToAssign).toBe(0);
  expect(z.rows.groceries).toEqual({ assigned: 0, activity: 0, available: 0, carried: 0 });
});

test('lines after month do not affect that month', () => {
  const v = computeBudget({ ...empty, transactions: [tx({ cat: 'rta', date: '2026-11-01', iqd: 100 }), tx({ cat: 'groceries', date: '2027-02-01', iqd: -50 })] }, '2026-12');
  expect(v.rows.groceries.activity).toBe(0);
  expect(v.readyToAssign).toBe(100);
});

describe('orphaned lines', () => {
  const inc = tx({ cat: 'rta', date: '2026-12-01', iqd: 1000 });
  test('line on a deleted category goes to needsCategory and RTA', () => {
    const gone = cat('gone', null, { deleted: true });
    const v = computeBudget({ ...empty, categories: [...empty.categories, gone], transactions: [inc, tx({ cat: 'gone', date: '2026-12-02', iqd: -300 })] }, '2026-12');
    expect(v.needsCategory).toBe(-300);
    expect(v.readyToAssign).toBe(700);
    expect(v.rows.gone).toBeUndefined();
  });
  test('line on an unknown category id goes to needsCategory and RTA', () => {
    const v = computeBudget({ ...empty, transactions: [inc, tx({ cat: 'nope', date: '2026-12-02', iqd: -300 })] }, '2026-12');
    expect(v.needsCategory).toBe(-300);
    expect(v.readyToAssign).toBe(700);
  });
  test('split parent with subs not summing to parent routes the difference to uncategorised', () => {
    // parent -100,000, sub -60,000 -> groceries -60,000; diff -40,000 uncategorised; RTA = 200,000 - 40,000
    const data = { ...empty,
      transactions: [tx({ cat: 'rta', date: '2026-12-01', iqd: 200000 }), tx({ cat: null, date: '2026-12-02', iqd: -100000, kind: 'split', id: 'p' })],
      subtransactions: [sub('p', 'groceries', -60000)] };
    const v = computeBudget(data, '2026-12');
    expect(v.rows.groceries.activity).toBe(-60000);
    expect(v.needsCategory).toBe(-40000);
    expect(v.readyToAssign).toBe(160000);
  });
  test('split parent with a non-null categoryId is not double-counted', () => {
    const data = { ...empty,
      transactions: [tx({ cat: 'eatingOut', date: '2026-12-02', iqd: -100, kind: 'split', id: 'p' })],
      subtransactions: [sub('p', 'groceries', -100)] };
    const v = computeBudget(data, '2026-12');
    expect(v.rows.groceries.activity).toBe(-100);
    expect(v.rows.eatingOut.activity).toBe(0);
    expect(v.needsCategory).toBe(0);
  });
  test('year boundary: Dec overspend shows at 2027-01', () => {
    // income 100k Dec, assign 10k, spend 30k -> avail -20k. Jan RTA = 100k-10k-20k = 70k
    const data = { ...empty,
      transactions: [tx({ cat: 'rta', date: '2026-12-01', iqd: 100000 }), tx({ cat: 'groceries', date: '2026-12-05', iqd: -30000 })],
      assignments: [asg('groceries', '2026-12', 10000)] };
    const v = computeBudget(data, '2027-01');
    expect(v.overspentLastMonth).toBe(-20000);
    expect(v.readyToAssign).toBe(70000);
    expect(v.rows.groceries.carried).toBe(0);
  });
});

describe('liability (I owe) accounts are off-budget', () => {
  const acct = (id: string, type: Account['type']): Account => ({
    ...base, id, name: id, type, currency: 'IQD', closed: false, sort: 0, icon: null,
  });
  const cash = acct('cash', 'cash');
  const loan = acct('loan', 'liability');
  const accounts = [cash, loan, acct('card', 'card')];

  test('transactions on a liability account are ignored', () => {
    const v = computeBudget({ ...empty, accounts, transactions: [
      tx({ cat: 'rta', date: '2026-12-01', iqd: 100000, account: 'cash' }),
      tx({ cat: null, date: '2026-12-01', iqd: -250000, kind: 'adjustment', account: 'loan' }),
      tx({ cat: null, date: '2026-12-02', iqd: -7000, account: 'loan' }),
      tx({ cat: 'groceries', date: '2026-12-02', iqd: -3000, account: 'loan' }),
      tx({ cat: null, date: '2026-12-02', iqd: -9000, kind: 'split', id: 'lp', account: 'loan' }),
    ], subtransactions: [sub('lp', 'eatingOut', -9000)] }, '2026-12');
    expect(v.readyToAssign).toBe(100000);
    expect(v.needsCategory).toBe(0);
    expect(v.rows.groceries.activity).toBe(0);
    expect(v.rows.eatingOut.activity).toBe(0);
  });

  test('transfer between two on-budget accounts stays ignored, even with a category', () => {
    const v = computeBudget({ ...empty, accounts, transactions: [
      tx({ cat: 'groceries', date: '2026-12-02', iqd: -5000, kind: 'transfer', account: 'cash', peerAccount: 'card' }),
      tx({ cat: null, date: '2026-12-02', iqd: 5000, kind: 'transfer', account: 'card', peerAccount: 'cash' }),
    ] }, '2026-12');
    expect(v.rows.groceries.activity).toBe(0);
    expect(v.readyToAssign).toBe(0);
    expect(v.needsCategory).toBe(0);
  });

  test('repayment to a liability counts as categorised activity on the on-budget side only', () => {
    const v = computeBudget({ ...empty, accounts, transactions: [
      tx({ cat: 'rta', date: '2026-12-01', iqd: 100000, account: 'cash' }),
      tx({ cat: 'groceries', date: '2026-12-03', iqd: -40000, kind: 'transfer', account: 'cash', peerAccount: 'loan' }),
      tx({ cat: null, date: '2026-12-03', iqd: 40000, kind: 'transfer', account: 'loan', peerAccount: 'cash' }),
    ], assignments: [asg('groceries', '2026-12', 40000)] }, '2026-12');
    expect(v.rows.groceries).toEqual({ assigned: 40000, activity: -40000, available: 0, carried: 0 });
    expect(v.readyToAssign).toBe(60000);
    expect(v.needsCategory).toBe(0);
  });

  test('one-sided transfer with no category needs a category; to RTA it is an inflow', () => {
    const v = computeBudget({ ...empty, accounts, transactions: [
      tx({ cat: null, date: '2026-12-03', iqd: -2000, kind: 'transfer', account: 'cash', peerAccount: 'loan' }),
      tx({ cat: 'rta', date: '2026-12-04', iqd: 50000, kind: 'transfer', account: 'cash', peerAccount: 'loan' }),
      tx({ cat: null, date: '2026-12-04', iqd: -50000, kind: 'transfer', account: 'loan', peerAccount: 'cash' }),
    ] }, '2026-12');
    expect(v.needsCategory).toBe(-2000);
    expect(v.readyToAssign).toBe(48000);
  });
});

test('lifetimeActivity sums a category over every month (Money owed: lent − repaid)', () => {
  const acct = { id: 'a', budgetId: 'b', updatedAt: '', deleted: false, name: 'Cash', type: 'cash', currency: 'IQD', closed: false, sort: 0, icon: null } as const;
  const cat = { id: 'karwan', budgetId: 'b', updatedAt: '', deleted: false, groupId: 'g', name: 'Lent to Karwan', sort: 0, hidden: false, icon: null, color: null, systemKey: null, target: null };
  const tx = (id: string, date: string, amount: number) => ({
    id, budgetId: 'b', updatedAt: '', deleted: false, accountId: 'a', date, time: null, amount, amountIqd: amount, rateMilli: 1000,
    payeeId: null, categoryId: 'karwan', name: null, kind: 'normal', transferPeerId: null, transferAccountId: null,
    cleared: 'uncleared', approved: true, categorySource: 'manual', flag: null, scheduleId: null,
  });
  const input = {
    accounts: [acct], categories: [cat], subtransactions: [], assignments: [],
    transactions: [tx('t1', '2026-11-03', -100_000), tx('t2', '2026-12-05', 40_000)],
  } as any;
  expect(computeBudget(input, '2026-12').lifetimeActivity).toEqual({ karwan: -60_000 });
  expect(computeBudget(input, '2026-11').lifetimeActivity).toEqual({ karwan: -60_000 });
});

test('December 9999 ends: the month after it has a longer year and sorts before it', () => {
  const v = computeBudget({ ...empty, transactions: [tx({ cat: 'rta', date: '9999-11-01', iqd: 5000 })] }, '9999-12');
  expect(v.readyToAssign).toBe(5000);
});
