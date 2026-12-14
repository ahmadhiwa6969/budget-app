import { reconcile } from '../../src/domain/reconcile';
import type { Account, Transaction } from '../../src/domain/types';

const account: Account = { id: 'a1', budgetId: 'b', updatedAt: '', deleted: false, name: 'A', type: 'cash', currency: 'USD', closed: false, sort: 0, icon: null };
const tx = (id: string, amount: number, cleared: Transaction['cleared']): Transaction => ({
  id, budgetId: 'b', updatedAt: '', deleted: false, accountId: 'a1', date: '2026-12-01', time: null, amount, amountIqd: 0,
  rateMilli: 1_310_000, payeeId: null, categoryId: null, name: null, kind: 'normal', transferPeerId: null, transferAccountId: null,
  cleared, approved: true, categorySource: 'manual', flag: null, scheduleId: null,
});

test('reconcile creates difference adjustment and locks cleared', () => {
  const txs = [tx('c', 10000, 'cleared'), tx('r', 5000, 'reconciled'), tx('u', 99999, 'uncleared')];
  const { adjustment, toReconcile } = reconcile(account, txs, 16000, '2026-12-09', 1_310_000, 'rta');
  expect(toReconcile).toEqual(['c']);
  expect(adjustment).toMatchObject({
    amount: 1000, amountIqd: 13_100, kind: 'adjustment', categoryId: 'rta', name: 'Reconciliation adjustment', cleared: 'reconciled', rateMilli: 1_310_000,
  });
});
test('reconcile with matching balance creates no adjustment', () => {
  const { adjustment, toReconcile } = reconcile(account, [tx('c', 10000, 'cleared')], 10000, '2026-12-09', 1_310_000, 'rta');
  expect(adjustment).toBeNull();
  expect(toReconcile).toEqual(['c']);
});

test('reconcile ignores revaluation rows', () => {
  const rev = { ...tx('v', 0, 'cleared'), kind: 'revaluation' as const };
  const { toReconcile } = reconcile(account, [tx('c', 10000, 'cleared'), rev], 10000, '2026-12-09', 1_310_000, 'rta');
  expect(toReconcile).toEqual(['c']);
});

test('a liability (I owe) account adjustment has no category', () => {
  const loan: Account = { ...account, type: 'liability', currency: 'IQD' };
  const { adjustment } = reconcile(loan, [tx('c', -10000, 'cleared')], -8000, '2026-12-09', 1000, 'rta');
  expect(adjustment).toMatchObject({ amount: 2000, amountIqd: 2000, categoryId: null, kind: 'adjustment' });
});
