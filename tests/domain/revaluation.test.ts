import { computeRevaluation } from '../../src/domain/revaluation';
import type { Account, Transaction } from '../../src/domain/types';

const acc = (o: Partial<Account>): Account => ({
  id: 'a1', budgetId: 'b', updatedAt: '', deleted: false, name: 'A', type: 'cash', currency: 'USD', closed: false, sort: 0, icon: null, ...o,
});
const tx = (o: Partial<Transaction>): Transaction => ({
  id: 't1', budgetId: 'b', updatedAt: '', deleted: false, accountId: 'a1', date: '2026-12-09', time: null, amount: 42000,
  amountIqd: 609_000, rateMilli: 1_450_000, payeeId: null, categoryId: null, name: null, kind: 'normal', transferPeerId: null,
  transferAccountId: null, cleared: 'uncleared', approved: true, categorySource: 'manual', flag: null, scheduleId: null, ...o,
});
const D = '2026-12-09';

test('revaluation +12,600 when $420 booked at 1450 and rate is 1480', () => {
  const rows = computeRevaluation([acc({})], [tx({})], () => 1_480_000, D, [], 'fx');
  expect(rows).toHaveLength(1);
  expect(rows[0]).toMatchObject({ kind: 'revaluation', amount: 0, amountIqd: 12_600, rateMilli: 1_480_000, categoryId: 'fx', accountId: 'a1', date: D, name: 'Rate change' });
});
test('second revaluation same day updates not duplicates', () => {
  const first = computeRevaluation([acc({})], [tx({})], () => 1_480_000, D, [], 'fx')[0];
  const saved = tx({ ...first, id: 'r1', amount: 0 } as Partial<Transaction>);
  const rows = computeRevaluation([acc({})], [tx({}), saved], () => 1_500_000, D, [saved], 'fx');
  expect(rows).toHaveLength(1);
  expect(rows[0].id).toBe('r1');
  expect(rows[0].amountIqd).toBe(21_000);
});
test('zero delta returns existing row with amountIqd 0, nothing when none', () => {
  const saved = tx({ id: 'r1', kind: 'revaluation', amount: 0, amountIqd: 12_600 });
  const rows = computeRevaluation([acc({})], [tx({}), saved], () => 1_450_000, D, [saved], 'fx');
  expect(rows).toHaveLength(1);
  expect(rows[0]).toMatchObject({ id: 'r1', amountIqd: 0 });
  expect(computeRevaluation([acc({})], [tx({})], () => 1_450_000, D, [], 'fx')).toEqual([]);
});
test('no revaluation for IQD-only budgets', () => {
  const a = acc({ currency: 'IQD' });
  expect(computeRevaluation([a], [tx({ amount: 5000, amountIqd: 5000, rateMilli: 1000 })], () => 1000, D, [], 'fx')).toEqual([]);
});
test('closed accounts are ignored; carrier is first open account', () => {
  const rows = computeRevaluation(
    [acc({ id: 'a0', closed: true, sort: 0 }), acc({ id: 'a2', sort: 2 }), acc({ id: 'a1', sort: 1 })],
    [tx({ accountId: 'a1' })], () => 1_480_000, D, [], 'fx');
  expect(rows[0].accountId).toBe('a1');
});

test('closing an account does not change the revaluation (closed money still counts)', () => {
  const accs = [acc({ id: 'a1', sort: 1 }), acc({ id: 'a2', sort: 2 })];
  const txs = [tx({ accountId: 'a1' }), tx({ id: 't2', accountId: 'a2' })];
  const first = computeRevaluation(accs, txs, () => 1_480_000, D, [], 'fx');
  expect(first[0].amountIqd).toBe(25_200);
  const saved = tx({ ...first[0], id: 'r1', amount: 0 } as Partial<Transaction>);
  const closed = [accs[0], { ...accs[1], closed: true }];
  const again = computeRevaluation(closed, [...txs, saved], () => 1_480_000, D, [saved], 'fx');
  expect(again).toHaveLength(1);
  expect(again[0]).toMatchObject({ id: 'r1', amountIqd: 25_200 });
});
test('carrier account closed: same-day row is still updated, not duplicated', () => {
  const accs = [acc({ id: 'a1', sort: 1, closed: true }), acc({ id: 'a2', sort: 2 })];
  const saved = tx({ id: 'r1', accountId: 'a1', kind: 'revaluation', amount: 0, amountIqd: 12_600, cleared: 'reconciled' });
  const rows = computeRevaluation(accs, [tx({ accountId: 'a1' }), saved], () => 1_500_000, D, [saved], 'fx');
  expect(rows).toHaveLength(1);
  expect(rows[0]).toMatchObject({ id: 'r1', accountId: 'a1', amountIqd: 21_000, cleared: 'reconciled' });
});
test('all accounts closed: carrier falls back to first account; null rate leaves things alone', () => {
  const accs = [acc({ id: 'a1', closed: true })];
  expect(computeRevaluation(accs, [tx({})], () => 1_480_000, D, [], 'fx')[0].accountId).toBe('a1');
  expect(computeRevaluation(accs, [tx({})], () => null, D, [], 'fx')).toEqual([]);
});

test('I owe (liability) accounts are excluded from revaluation', () => {
  const loan = acc({ id: 'loan', type: 'liability' });
  // Only a liability holds USD: no Rate change row at all.
  expect(computeRevaluation([loan], [tx({ accountId: 'loan', amount: -42000, amountIqd: -609_000 })], () => 1_480_000, D, [], 'fx')).toEqual([]);
  // Alongside an on-budget USD account, only that account's balance is revalued and it carries the row.
  const rows = computeRevaluation(
    [acc({ id: 'loan', type: 'liability', sort: 0 }), acc({ id: 'a1', sort: 1 })],
    [tx({ accountId: 'a1' }), tx({ id: 't2', accountId: 'loan', amount: -42000, amountIqd: -609_000 })],
    () => 1_480_000, D, [], 'fx');
  expect(rows).toHaveLength(1);
  expect(rows[0]).toMatchObject({ accountId: 'a1', amountIqd: 12_600 });
});
