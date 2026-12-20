import {
  buildSearchIndex,
  dateBounds,
  EMPTY_FILTERS,
  normaliseText,
  numericToken,
  searchTransactions,
  type SearchData,
  type SearchFilters,
} from '../../src/domain/search';
import type { Transaction } from '../../src/domain/types';
import { acct, base, cat, grp, tx } from '../support/reportFixtures';

const D: SearchData = {
  accounts: [
    acct('a1', 'cash', 'IQD', { name: 'Cash' }),
    acct('a2', 'card', 'IQD', { name: 'FIB' }),
    acct('a3', 'wallet', 'USD', { name: 'Dollars' }),
  ],
  groups: [grp('gE', 'Everyday', 1), grp('gB', 'Bills', 2), grp('gS', 'System', 9)],
  categories: [
    cat('cG', 'gE', 1, { name: 'Groceries' }),
    cat('cF', 'gE', 2, { name: 'Fuel' }),
    cat('cR', 'gB', 1, { name: 'Rent' }),
    cat('rta', 'gS', 0, { name: 'rta', systemKey: 'rta' }),
  ],
  payees: [
    { ...base, id: 'p1', name: 'Hiwa Market', defaultCategoryId: null },
    { ...base, id: 'p2', name: 'مطعم الأصدقاء', defaultCategoryId: null },
  ],
  transactions: [
    tx({ id: 't1', account: 'a1', cat: 'cG', date: '2026-12-18', iqd: -25_000, payee: 'p1', name: 'weekly shop' }),
    tx({ id: 't2', account: 'a2', cat: 'cR', date: '2026-12-19', iqd: -400_000, approved: false }),
    tx({ id: 't3', account: 'a3', cat: 'cF', date: '2026-12-10', iqd: -16_375, amount: -1_250, rateMilli: 1_310_000, payee: 'p2' }),
    tx({ id: 't4', account: 'a1', cat: 'rta', date: '2026-11-30', iqd: 1_000_000, name: 'Salary' }),
    tx({ id: 't5', account: 'a2', cat: null, date: '2026-12-15', iqd: -50_000, kind: 'transfer', peer: 't6', peerAccount: 'a1' }),
    tx({ id: 't6', account: 'a1', cat: null, date: '2026-12-15', iqd: 50_000, kind: 'transfer', peer: 't5', peerAccount: 'a2' }),
    tx({ id: 't7', account: 'a1', cat: null, date: '2026-12-05', iqd: -30_000, kind: 'split' }),
    tx({ id: 't8', account: 'a3', cat: null, date: '2026-12-01', iqd: 500, amount: 0, kind: 'revaluation' }),
    tx({ id: 't9', account: 'a1', cat: 'cG', date: '2026-12-17', iqd: -99, deleted: true }),
  ],
  subtransactions: [
    { ...base, id: 's1', transactionId: 't7', categoryId: 'cG', amount: -20_000, amountIqd: -20_000, name: 'veg' },
    { ...base, id: 's2', transactionId: 't7', categoryId: 'cF', amount: -10_000, amountIqd: -10_000, name: null },
  ],
};

const TODAY = '2026-12-20';
const ids = (r: { hits: { tx: { id: string } }[] }) => r.hits.map((h) => h.tx.id);
const idx = buildSearchIndex(D);

test('no query, no filters: newest first, transfer once, revaluation and deleted out', () => {
  const r = searchTransactions(idx, '', EMPTY_FILTERS, TODAY);
  expect(ids(r)).toEqual(['t2', 't1', 't5', 't3', 't7', 't4']);
  expect(r.count).toBe(6);
  expect(r.netIqd).toBe(528_625);
});

test('amount tokens match the exact absolute amount', () => {
  for (const q of ['25000', '25,000', '٢٥٠٠٠']) expect(ids(searchTransactions(idx, q, EMPTY_FILTERS, TODAY))).toEqual(['t1']);
  expect(ids(searchTransactions(idx, '12.5', EMPTY_FILTERS, TODAY))).toEqual(['t3']);
  expect(ids(searchTransactions(idx, '2500', EMPTY_FILTERS, TODAY))).toEqual([]);
});

test('text matches payee, memo, category, group, account and split parts', () => {
  const q = (s: string) => ids(searchTransactions(idx, s, EMPTY_FILTERS, TODAY));
  expect(q('hiwa')).toEqual(['t1']);
  expect(q('WEEKLY')).toEqual(['t1']);
  expect(q('rent')).toEqual(['t2']);
  expect(q('everyday')).toEqual(['t1', 't3', 't7']);
  expect(q('dollars')).toEqual(['t3']);
  expect(q('veg')).toEqual(['t7']);
  expect(q('fib')).toEqual(['t2', 't5']);
});

test('Arabic normalisation and AND tokens', () => {
  const q = (s: string) => ids(searchTransactions(idx, s, EMPTY_FILTERS, TODAY));
  expect(q('مطعم الاصدقاء')).toEqual(['t3']);
  expect(q('hiwa shop')).toEqual(['t1']);
  expect(q('hiwa rent')).toEqual([]);
});

test('normaliseText and numericToken', () => {
  expect(normaliseText('  ٱلْكِتَـابُ  ۱۲۳ ')).toBe('ٱلكتاب 123');
  expect(normaliseText('أإآ ة ى ی ک')).toBe('ااا ه ي ي ك');
  expect(numericToken('25,000')!.minorFor(0)).toBe(25_000);
  expect(numericToken('12.5')!.minorFor(2)).toBe(1_250);
  expect(numericToken('12.5')!.minorFor(0)).toBeNull();
  expect(numericToken('hiwa')).toBeNull();
  expect(numericToken('.')).toBeNull();
});

test('date presets', () => {
  const f = (p: Partial<SearchFilters>) => searchTransactions(idx, '', { ...EMPTY_FILTERS, ...p }, TODAY);
  expect(f({ date: 'this_month' })).toMatchObject({ count: 5, netIqd: -471_375 });
  expect(ids(f({ date: 'last_month' }))).toEqual(['t4']);
  expect(ids(f({ date: 'custom', from: '2026-12-10', to: '2026-12-15' }))).toEqual(['t5', 't3']);
  expect(dateBounds({ ...EMPTY_FILTERS, date: '3m' }, TODAY)).toEqual({ from: '2026-10-01', to: '2026-12-31' });
  expect(dateBounds({ ...EMPTY_FILTERS, date: 'this_year' }, TODAY)).toEqual({ from: '2026-01-01', to: '2026-12-31' });
  expect(dateBounds({ ...EMPTY_FILTERS, date: 'last_month' }, '2027-01-05')).toEqual({ from: '2026-12-01', to: '2026-12-31' });
  expect(dateBounds({ ...EMPTY_FILTERS, date: 'this_month' }, '2028-02-10')).toEqual({ from: '2028-02-01', to: '2028-02-29' });
  expect(dateBounds(EMPTY_FILTERS, TODAY)).toEqual({ from: null, to: null });
});

test('account filter: from-leg, to-leg, and transfers inside the selection count 0', () => {
  const f = (accountIds: string[]) => searchTransactions(idx, '', { ...EMPTY_FILTERS, accountIds }, TODAY);
  expect(f(['a2'])).toMatchObject({ netIqd: -450_000 });
  expect(ids(f(['a2']))).toEqual(['t2', 't5']);
  expect(ids(f(['a1']))).toEqual(['t1', 't6', 't7', 't4']);
  expect(f(['a1']).netIqd).toBe(995_000);
  expect(f(['a1', 'a2']).netIqd).toBe(545_000);
});

test('category and group filters; split counts matching parts only', () => {
  const fuel = searchTransactions(idx, '', { ...EMPTY_FILTERS, category: { kind: 'category', id: 'cF' } }, TODAY);
  expect(ids(fuel)).toEqual(['t3', 't7']);
  expect(fuel.hits[1].parts!.map((p) => p.id)).toEqual(['s2']);
  expect(fuel.netIqd).toBe(-26_375);
  expect(searchTransactions(idx, '', { ...EMPTY_FILTERS, category: { kind: 'group', id: 'gE' } }, TODAY).netIqd).toBe(-71_375);
});

test('type, needs approval and payee filters', () => {
  const f = (p: Partial<SearchFilters>) => ids(searchTransactions(idx, '', { ...EMPTY_FILTERS, ...p }, TODAY));
  expect(f({ type: 'expense' })).toEqual(['t2', 't1', 't3', 't7']);
  expect(f({ type: 'income' })).toEqual(['t4']);
  expect(f({ type: 'transfer' })).toEqual(['t5']);
  expect(f({ needsApproval: true })).toEqual(['t2']);
  expect(f({ payeeId: 'p1' })).toEqual(['t1']);
});

test('same-day rows order by time (null last), then id, newest first', () => {
  const mk = (id: string, time: string | null) => tx({ id, account: 'a1', cat: 'cG', date: '2026-12-01', iqd: -1, time: time ?? undefined });
  const small = buildSearchIndex({ ...D, transactions: [mk('x1', null), mk('x2', '09:00'), mk('x3', '18:00'), mk('x4', '09:00')], subtransactions: [] });
  expect(ids(searchTransactions(small, '', EMPTY_FILTERS, TODAY))).toEqual(['x3', 'x4', 'x2', 'x1']);
});

test('searches 20,000 rows quickly', () => {
  const cats = ['cG', 'cF', 'cR', 'cG'];
  const start = Date.UTC(2026, 0, 1);
  const rows: Transaction[] = Array.from({ length: 20_000 }, (_, i) =>
    tx({
      id: `n${i}`,
      account: 'a1',
      cat: cats[i % 4],
      date: new Date(start + (i % 300) * 86_400_000).toISOString().slice(0, 10),
      iqd: -(i + 1) * 5,
    }),
  );
  const t0 = Date.now();
  const big = buildSearchIndex({ ...D, transactions: rows, subtransactions: [] });
  const r = searchTransactions(big, 'groceries 25000', EMPTY_FILTERS, TODAY);
  expect(Date.now() - t0).toBeLessThan(400);
  expect(r.count).toBe(1);
});
