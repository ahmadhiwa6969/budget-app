import { balanceAdjustment } from '../../src/domain/setBalance';
import type { Account, Transaction } from '../../src/domain/types';

const account: Account = { id: 'a1', budgetId: 'b', updatedAt: '', deleted: false, name: 'A', type: 'cash', currency: 'USD', closed: false, sort: 0, icon: null };
const tx = (id: string, amount: number, extra: Partial<Transaction> = {}): Transaction => ({
  id, budgetId: 'b', updatedAt: '', deleted: false, accountId: 'a1', date: '2026-12-01', time: null, amount, amountIqd: 0,
  rateMilli: 1_310_000, payeeId: null, categoryId: null, name: null, kind: 'normal', transferPeerId: null, transferAccountId: null,
  cleared: 'uncleared', approved: true, categorySource: 'manual', flag: null, scheduleId: null, ...extra,
});

test('lower actual gives a negative adjustment in the chosen category', () => {
  const adj = balanceAdjustment(account, [tx('a', 10000), tx('b', 5000, { cleared: 'reconciled' })], 12000, '2026-12-09', 1_310_000, 'groc');
  expect(adj).toMatchObject({
    amount: -3000, amountIqd: -39_300, rateMilli: 1_310_000, categoryId: 'groc', name: 'Balance adjustment', kind: 'adjustment',
    cleared: 'cleared', approved: true, categorySource: 'manual', flag: null, scheduleId: null, time: null, payeeId: null, date: '2026-12-09',
  });
});

test('higher actual gives a positive adjustment', () => {
  expect(balanceAdjustment(account, [tx('a', 10000)], 11000, '2026-12-09', 1_310_000, 'rta')).toMatchObject({ amount: 1000, categoryId: 'rta' });
});

test('same amount gives null', () => {
  expect(balanceAdjustment(account, [tx('a', 10000)], 10000, '2026-12-09', 1_310_000, 'rta')).toBeNull();
});

test('ignores deleted, other-account and revaluation rows', () => {
  const rows = [tx('a', 10000), tx('d', 999, { deleted: true }), tx('o', 777, { accountId: 'a2' }), tx('v', 555, { kind: 'revaluation' })];
  expect(balanceAdjustment(account, rows, 10000, '2026-12-09', 1_310_000, 'rta')).toBeNull();
});

test('liability account always gets a null category; IQD uses rate 1000', () => {
  const loan: Account = { ...account, type: 'liability', currency: 'IQD' };
  const adj = balanceAdjustment(loan, [tx('a', -250000)], -200000, '2026-12-09', 777, 'rta');
  expect(adj).toMatchObject({ amount: 50000, amountIqd: 50000, rateMilli: 1000, categoryId: null });
});
