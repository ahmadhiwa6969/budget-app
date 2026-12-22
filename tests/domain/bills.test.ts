import { detectBills, type BillInput } from '../../src/domain/bills';
import { buildImportPlan, rowId } from '../../src/domain/importPlan';
import { parseMoneyLover } from '../../src/domain/moneyLover';
import { shiftDays } from '../../src/domain/schedule';
import type { Payee, ScheduledTransaction, Transaction } from '../../src/domain/types';
import { acct, base, cat, rate, tx } from '../support/reportFixtures';

const TODAY = '2026-12-21';

const payee = (id: string, name: string): Payee => ({ ...base, id, name, defaultCategoryId: null });
const sched = (o: Partial<ScheduledTransaction>): ScheduledTransaction => ({
  ...base,
  id: 's1',
  accountId: 'cash',
  transferAccountId: null,
  categoryId: null,
  payeeId: null,
  name: null,
  amount: -25_000,
  rule: { freq: 'month', every: 1 },
  anchorDay: 10,
  startDate: '2026-12-10',
  endDate: null,
  maxCount: null,
  enteredCount: 1,
  nextDate: '2027-01-10',
  remind: true,
  ...o,
});

const accounts = [
  acct('cash', 'cash', 'IQD'),
  acct('fib', 'wallet', 'IQD'),
  acct('usd', 'wallet', 'USD'),
  acct('old', 'cash', 'IQD', { closed: true }),
];
const categories = [
  cat('net', 'g', 1, { name: 'Internet' }),
  cat('fit', 'g', 2, { name: 'Gym' }),
  cat('phone', 'g', 3, { name: 'Phone' }),
  cat('rta', 'g', 0, { systemKey: 'rta' }),
];
const payees = [
  payee('pE', 'Earthlink'),
  payee('pR', 'Car registration'),
  payee('pN', 'Netflix'),
  payee('pW', 'Water'),
  payee('pH', 'Hiwa Market'),
  payee('pB', 'Barber'),
  payee('pK', 'Korek'),
  payee('pA', 'Asiacell'),
  payee('pS', 'Shop'),
];
const inp = (rows: Transaction[], extra: Partial<BillInput> = {}): BillInput => ({
  accounts,
  categories,
  payees,
  transactions: rows,
  schedules: [],
  rates: [rate('USD', 1_310_000)],
  ...extra,
});

type Opts = { cat?: string | null; payee?: string | null; name?: string | null; kind?: Transaction['kind'] };
const ex = (id: string, account: string, date: string, amount: number, o?: Opts) =>
  tx({ id, account, date, iqd: amount, cat: o?.cat ?? null, payee: o?.payee ?? null, name: o?.name ?? null, kind: o?.kind });
const monthly = (prefix: string, account: string, dates: string[], amount: number, o?: Opts) =>
  dates.map((d, i) => ex(`${prefix}${i + 1}`, account, d, amount, o));

const earthlink = [
  ex('e1', 'fib', '2026-09-05', -35_000, { payee: 'pE', cat: 'net' }),
  ex('e2', 'fib', '2026-10-04', -35_000, { payee: 'pE', cat: 'net' }),
  ex('e3', 'fib', '2026-11-06', -36_000, { payee: 'pE', cat: 'net' }),
  ex('e4', 'fib', '2026-12-05', -35_000, { payee: 'pE', cat: 'net' }),
];
const gym = [
  ex('g1', 'cash', '2026-11-30', -10_000, { cat: 'fit', name: 'Gym' }),
  ex('g2', 'cash', '2026-12-07', -10_000, { cat: 'fit', name: 'gym ' }),
  ex('g3', 'cash', '2026-12-14', -10_000, { cat: 'fit', name: 'GYM' }),
  ex('g4', 'cash', '2026-12-21', -10_000, { cat: 'fit', name: 'Gym' }),
];
const car = [
  ex('r1', 'cash', '2024-12-30', -150_000, { payee: 'pR' }),
  ex('r2', 'cash', '2025-12-28', -150_000, { payee: 'pR' }),
];
const netflix = ['2026-10-12', '2026-11-12', '2026-12-12'].map((date, i) =>
  tx({ id: `n${i + 1}`, account: 'usd', date, amount: -1_549, iqd: -20_292, rateMilli: 1_310_000, cat: null, payee: 'pN' }),
);

test('monthly bill with ±3-day drift and a 10% price wobble', () => {
  expect(detectBills(inp(earthlink), TODAY)).toEqual([
    {
      id: 'month|IQD|p:pE|e4',
      key: 'month|IQD|p:pE',
      name: 'Earthlink',
      payeeId: 'pE',
      currency: 'IQD',
      accountId: 'fib',
      categoryId: 'net',
      rule: { freq: 'month', every: 1 },
      typicalAmount: 35_000,
      typicalIqd: 35_000,
      count: 4,
      latestTransactionId: 'e4',
      latestDate: '2026-12-05',
      nextDate: '2027-01-05',
    },
  ]);
});

test('weekly by memo, case and spaces normalised; name as typed on the newest row', () => {
  expect(detectBills(inp(gym), TODAY)).toMatchObject([
    { key: 'week|IQD|n:gym', name: 'Gym', count: 4, nextDate: '2026-12-28', rule: { freq: 'week', every: 1 } },
  ]);
});

test('yearly needs two, within ±7 days', () => {
  expect(detectBills(inp(car), TODAY)).toMatchObject([{ key: 'year|IQD|p:pR', count: 2, nextDate: '2026-12-28' }]);
});

test('USD: typical in USD minor units, IQD at the effective rate; null without a rate', () => {
  expect(detectBills(inp(netflix), TODAY)).toMatchObject([
    { currency: 'USD', typicalAmount: 1_549, typicalIqd: 20_292, nextDate: '2027-01-12' },
  ]);
  expect(detectBills({ ...inp(netflix), rates: [] }, TODAY)[0].typicalIqd).toBeNull();
});

test('fewer than 4 need identical amounts; 4 within 10% of the median pass', () => {
  const water3 = [
    ex('w2', 'cash', '2026-10-10', -10_000, { payee: 'pW' }),
    ex('w3', 'cash', '2026-11-10', -10_500, { payee: 'pW' }),
    ex('w4', 'cash', '2026-12-10', -10_000, { payee: 'pW' }),
  ];
  expect(detectBills(inp(water3), TODAY)).toEqual([]);
  const water4 = [ex('w1', 'cash', '2026-09-10', -10_000, { payee: 'pW' }), ...water3];
  expect(detectBills(inp(water4), TODAY)).toMatchObject([{ key: 'month|IQD|p:pW', count: 4, typicalAmount: 10_000 }]);
});

test('irregular spending, same-day repeats and an extra visit are not bills', () => {
  const hiwa = [
    ex('h1', 'cash', '2026-12-01', -25_000, { payee: 'pH' }),
    ex('h2', 'cash', '2026-12-03', -40_000, { payee: 'pH' }),
    ex('h3', 'cash', '2026-12-10', -25_000, { payee: 'pH' }),
    ex('h4', 'cash', '2026-12-18', -30_000, { payee: 'pH' }),
  ];
  const coffee = [
    ex('c1', 'cash', '2026-12-13', -2_000, { name: 'Coffee' }),
    ex('c2', 'cash', '2026-12-20', -2_000, { name: 'Coffee' }),
    ex('c3', 'cash', '2026-12-20', -2_000, { name: 'Coffee' }),
  ];
  const barber = monthly('b', 'cash', ['2026-10-15', '2026-11-15', '2026-11-25', '2026-12-15'], -15_000, { payee: 'pB' });
  expect(detectBills(inp([...hiwa, ...coffee, ...barber]), TODAY)).toEqual([]);
});

test('exclusions', () => {
  const none = (rows: Transaction[], schedules: ScheduledTransaction[] = []) =>
    expect(detectBills({ ...inp(rows), schedules }, TODAY)).toEqual([]);
  none(monthly('t', 'cash', ['2026-10-01', '2026-11-01', '2026-12-01'], -100_000, { kind: 'transfer', name: 'Savings' }));
  none(monthly('k', 'cash', ['2026-10-02', '2026-11-02', '2026-12-02'], -25_000, { payee: 'pK' }).map((t) => ({ ...t, scheduleId: 's-old' })));
  const asia = monthly('a', 'cash', ['2026-10-10', '2026-11-10', '2026-12-10'], -25_000, { payee: 'pA' });
  none(asia, [sched({ payeeId: 'pA' })]);
  expect(detectBills({ ...inp(asia), schedules: [sched({ payeeId: 'pA', deleted: true })] }, TODAY)).toHaveLength(1);
  expect(detectBills({ ...inp(asia), schedules: [sched({ payeeId: 'pA', nextDate: null })] }, TODAY)).toHaveLength(1);
  none(monthly('s', 'cash', ['2026-10-01', '2026-11-01', '2026-12-01'], 1_000_000, { cat: 'rta' })); // income
  none(monthly('o', 'old', ['2026-10-03', '2026-11-03', '2026-12-03'], -5_000, { name: 'Club' })); // closed account
  none(monthly('g', 'cash', ['2026-06-10', '2026-07-10', '2026-08-10'], -20_000, { name: 'Old gym' })); // stopped
  none(monthly('d', 'cash', ['2026-09-20', '2026-10-20', '2026-11-20'], -30_000, { name: 'Due' })); // next 2026-12-20 ≤ today
  none([...monthly('x', 'cash', ['2026-10-01', '2026-11-01'], -5_000, { payee: 'pS' }), ex('x3', 'usd', '2026-12-01', -5_000, { payee: 'pS' })]);
  none(earthlink.map((t) => ({ ...t, deleted: true })));
});

test('rows dated after today and rows on deleted accounts are not candidates', () => {
  const future = monthly('f', 'cash', ['2026-11-25', '2026-12-25', '2027-01-25'], -5_000, { name: 'Later' });
  expect(detectBills(inp(future), TODAY)).toEqual([]);
  const gone = { ...inp(earthlink), accounts: accounts.map((a) => (a.id === 'fib' ? { ...a, deleted: true } : a)) };
  expect(detectBills(gone, TODAY)).toEqual([]);
});

test('one payee, two series; dismissing the key hides both', () => {
  const asiaTwo = [
    ...monthly('a', 'cash', ['2026-10-10', '2026-11-10', '2026-12-10'], -25_000, { payee: 'pA' }),
    ...monthly('b', 'cash', ['2026-10-20', '2026-11-20', '2026-12-20'], -10_000, { payee: 'pA' }),
  ];
  const r = detectBills(inp(asiaTwo), TODAY);
  expect(r.map((s) => [s.key, s.typicalAmount, s.nextDate])).toEqual([
    ['month|IQD|p:pA', 25_000, '2027-01-10'],
    ['month|IQD|p:pA', 10_000, '2027-01-20'],
  ]);
  expect(new Set(r.map((s) => s.id)).size).toBe(2);
  expect(detectBills(inp(asiaTwo), TODAY, new Set(['month|IQD|p:pA']))).toEqual([]);
});

test('category fallback; schedules block name and category series', () => {
  const phone = monthly('ph', 'cash', ['2026-10-14', '2026-11-14', '2026-12-14'], -10_000, { cat: 'phone' });
  expect(detectBills(inp(phone), TODAY)).toMatchObject([{ key: 'month|IQD|c:phone', name: 'Phone', nextDate: '2027-01-14' }]);
  expect(detectBills({ ...inp(phone), schedules: [sched({ categoryId: 'phone' })] }, TODAY)).toEqual([]);
  expect(detectBills({ ...inp(gym), schedules: [sched({ name: 'GYM' })] }, TODAY)).toEqual([]);
});

test('a live schedule blocks the same bill recorded by payee or by memo', () => {
  const dates = ['2026-10-10', '2026-11-10', '2026-12-10'];
  const byMemo = monthly('m', 'cash', dates, -25_000, { name: ' asiacell ' });
  const byPayee = monthly('p', 'cash', dates, -25_000, { payee: 'pA' });
  const found = (rows: Transaction[], s: Partial<ScheduledTransaction>) =>
    detectBills({ ...inp(rows), schedules: [sched(s)] }, TODAY).map((b) => b.key);
  expect(found(byMemo, { payeeId: 'pA' })).toEqual([]);
  expect(found(byPayee, { name: 'ASIACELL' })).toEqual([]);
  // Another payee's schedule, or one that is not live, blocks neither.
  expect(found(byMemo, { payeeId: 'pK' })).toEqual(['month|IQD|n:asiacell']);
  expect(found(byPayee, { name: 'Korek' })).toEqual(['month|IQD|p:pA']);
  expect(found(byMemo, { payeeId: 'pA', deleted: true })).toEqual(['month|IQD|n:asiacell']);
  expect(found(byPayee, { name: 'Asiacell', nextDate: null })).toEqual(['month|IQD|p:pA']);
  // A payee schedule's memo is only a note: it does not block rows with that memo.
  expect(found(byMemo, { payeeId: 'pK', name: 'Asiacell' })).toEqual(['month|IQD|n:asiacell']);
});

test('order: next date, then name', () => {
  expect(detectBills(inp([...earthlink, ...gym, ...car, ...netflix]), TODAY).map((s) => s.name)).toEqual([
    'Car registration',
    'Gym',
    'Earthlink',
    'Netflix',
  ]);
});

test('imported Money Lover history: memo and category series', () => {
  const text = [
    'Id;Date;Category;Amount;Currency;Note;Wallet;With',
    '1;08/10/2026;Internet;-35.000;IQD;;Cash;Earthlink',
    '2;08/11/2026;Internet;-35.000;IQD;;Cash;Earthlink',
    '3;07/12/2026;Internet;-35.000;IQD;;Cash;Earthlink',
    '4;01/09/2026;Bills;-12.000;IQD;Generator;Cash;',
    '5;03/10/2026;Bills;-12.000;IQD;Generator ;Cash;',
    '6;03/11/2026;Bills;-13.000;IQD;generator;Cash;',
    '7;02/12/2026;Bills;-12.500;IQD;GENERATOR;Cash;',
    '8;14/10/2026;Phone;-10.000;IQD;;Cash;',
    '9;14/11/2026;Phone;-10.000;IQD;;Cash;',
    '10;14/12/2026;Phone;-10.000;IQD;;Cash;',
    '11;10/12/2026;Food & Beverage;-25.000;IQD;غداء;Cash;',
    '12;10/12/2026;Food & Beverage;-25.000;IQD;غداء;Cash;',
    '13;01/12/2026;Salary;1.500.000;IQD;;Cash;',
  ].join('\n');
  const file = parseMoneyLover(text);
  const importAccounts = [acct('acash', 'cash', 'IQD')];
  const plan = buildImportPlan({
    budgetId: 'b1',
    file,
    accounts: importAccounts,
    accountIdByWallet: { Cash: 'acash' },
    categoryIdByName: { Internet: 'cNet', Bills: 'cBills', Phone: 'cPhone', 'Food & Beverage': 'cFood', Salary: 'rta' },
    payeeIdByName: { Earthlink: 'pE' },
    rtaId: 'rta',
    feeCategoryId: 'fees',
    rateFor: () => 1000,
    existing: new Set(),
    transactions: [],
    keepBalances: false,
    newAccountIds: new Set(),
  });
  const rows: Transaction[] = plan.rows.map((r) => ({ ...r, budgetId: 'b1', updatedAt: '', deleted: false }));
  const importedInput: BillInput = {
    accounts: importAccounts,
    categories: [
      cat('cNet', 'g', 1, { name: 'Internet' }),
      cat('cBills', 'g', 2, { name: 'Bills' }),
      cat('cPhone', 'g', 3, { name: 'Phone' }),
      cat('cFood', 'g', 4, { name: 'Food & Beverage' }),
      cat('rta', 'g', 0, { systemKey: 'rta' }),
    ],
    payees: [payee('pE', 'Earthlink')],
    transactions: rows,
    schedules: [],
    rates: [],
  };
  const r = detectBills(importedInput, TODAY);
  expect(r.map((s) => [s.name, s.key, s.count, s.typicalAmount, s.nextDate])).toEqual([
    ['GENERATOR', 'month|IQD|n:generator', 4, 12_000, '2027-01-02'],
    ['Earthlink', 'month|IQD|p:pE', 3, 35_000, '2027-01-07'],
    ['Phone', 'month|IQD|c:cPhone', 3, 10_000, '2027-01-14'],
  ]);
  // line 4 = the 07/12 Earthlink row (the header is line 1)
  expect(r[1].latestTransactionId).toBe(rowId('b1', file.rows.find((x) => x.line === 4)!.key));
});

test('20,000 rows quickly', () => {
  const rows20k = Array.from({ length: 20_000 }, (_, i) =>
    ex(`q${i}`, 'cash', shiftDays('2026-01-01', i % 350), -(1_000 + ((i * 7_919) % 50_000)), { payee: `p${i % 500}` }),
  );
  const t0 = Date.now();
  const r = detectBills(inp([...rows20k, ...earthlink]), TODAY);
  expect(Date.now() - t0).toBeLessThan(400);
  expect(r).toContainEqual(expect.objectContaining({ key: 'month|IQD|p:pE' }));
});
