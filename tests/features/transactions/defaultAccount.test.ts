import type { Account, Transaction } from '../../../src/domain/types';
import { defaultAccountId } from '../../../src/features/transactions/useQuickAddDefaults';

const base = { budgetId: 'b1', deleted: false };
const acct = (id: string, sort: number, over: Partial<Account> = {}): Account => ({
  ...base, updatedAt: '2026-12-01T00:00:00Z', id, name: id, type: 'cash', currency: 'IQD', closed: false, sort, icon: null, ...over,
});
const tx = (id: string, accountId: string, amount: number, updatedAt: string, over: Partial<Transaction> = {}): Transaction => ({
  ...base, updatedAt, id, accountId, date: '2026-12-10', time: null, amount, amountIqd: amount, rateMilli: 1000, payeeId: null,
  categoryId: null, name: null, kind: 'normal', transferPeerId: null, transferAccountId: null, cleared: 'uncleared', approved: true,
  categorySource: 'manual', flag: null, scheduleId: null, ...over,
});
const transfer = (from: string, to: string, at: string, laterHalf: 'from' | 'to'): Transaction[] => {
  const late = at.replace('00Z', '01Z');
  return [
    tx('out', from, -1000, laterHalf === 'from' ? late : at, { kind: 'transfer', transferPeerId: 'in', transferAccountId: to }),
    tx('in', to, 1000, laterHalf === 'to' ? late : at, { kind: 'transfer', transferPeerId: 'out', transferAccountId: from }),
  ];
};

const accounts = [acct('first', 1), acct('qi', 2), acct('usd', 3, { currency: 'USD' }), acct('owed', 4, { type: 'liability' })];

describe('defaultAccountId', () => {
  test.each(['from', 'to'] as const)('after a transfer: the account the money left (%s half written last)', (half) => {
    const rows = transfer('qi', 'usd', '2026-12-10T10:00:00Z', half);
    expect(defaultAccountId(accounts, rows)).toBe('qi');
    expect(defaultAccountId(accounts, [...rows].reverse())).toBe('qi');
  });

  test('a later payment in the receiving account counts', () => {
    const rows = [...transfer('qi', 'usd', '2026-12-10T10:00:00Z', 'to'), tx('p', 'usd', -500, '2026-12-10T11:00:00Z')];
    expect(defaultAccountId(accounts, rows)).toBe('usd');
  });

  test('borrowed money: the account it came into, since a debt is never the default', () => {
    expect(defaultAccountId(accounts, transfer('owed', 'qi', '2026-12-10T10:00:00Z', 'to'))).toBe('qi');
  });

  test('income counts like a payment', () => {
    expect(defaultAccountId(accounts, [tx('i', 'qi', 900, '2026-12-10T10:00:00Z')])).toBe('qi');
  });
});
