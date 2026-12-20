import type { Account, Category, CategoryGroup, Transaction } from '../../../src/domain/types';
import { buildSnapshot, type SnapshotInput } from '../../../src/features/widgets/snapshot';
import { defaultLook } from '../../../src/domain/categoryLooks';
import { EMPTY_SNAPSHOT } from '../../../src/features/widgets/types';

const NOW = '2026-12-11';
const base = { budgetId: 'b1', updatedAt: '2026-12-01T00:00:00Z', deleted: false };

const group = (id: string, name: string, sort: number, hidden = false): CategoryGroup => ({ ...base, id, name, sort, hidden });
const cat = (id: string, groupId: string, sort: number, over: Partial<Category> = {}): Category => ({
  ...base, id, groupId, name: id, sort, hidden: false, icon: null, color: null, systemKey: null, target: null, ...over,
});
const acct = (id: string, sort: number, over: Partial<Account> = {}): Account => ({
  ...base, id, name: id, type: 'cash', currency: 'IQD', closed: false, sort, icon: null, ...over,
});
let n = 0;
const tx = (accountId: string, categoryId: string | null, date: string, amount = -1000, over: Partial<Transaction> = {}): Transaction => ({
  ...base, id: `t${n++}`, accountId, date, time: null, amount, amountIqd: amount, rateMilli: 1000, payeeId: null, categoryId,
  name: null, kind: 'normal', transferPeerId: null, transferAccountId: null, cleared: 'uncleared', approved: true,
  categorySource: 'manual', flag: null, scheduleId: null, ...over,
});
const repeat = (k: number, f: () => Transaction) => Array.from({ length: k }, f);

const groups = [group('gS', 'System', 0, true), group('gA', 'Everyday', 1), group('gO', 'Money owed', 2)];
const rta = cat('rta', 'gS', 0, { name: 'Inflow: Ready to Assign', systemKey: 'rta', hidden: true });
const fees = cat('fees', 'gA', 99, { systemKey: 'bank_fees' });
const c = ['c1', 'c2', 'c3', 'c4', 'c5'].map((id, i) => cat(id, 'gA', i + 1));
const lentA = cat('lentA', 'gO', 1, { name: 'Lent to Ali' });
const lentB = cat('lentB', 'gO', 2, { name: 'Lent to Sara' });

function input(over: Partial<SnapshotInput> = {}): SnapshotInput {
  return {
    budgetId: 'b1', seeded: true, showAmounts: true,
    accounts: [acct('cash', 1)], categories: [rta, fees, ...c, lentA, lentB], groups, transactions: [],
    rtaIqd: 250_000, balances: { cash: 133_000 }, now: NOW, ...over,
  };
}

describe('buildSnapshot', () => {
  test('expense chips are the 4 most-used spending categories in the last 60 days, most first, no system categories', () => {
    const transactions = [
      ...repeat(5, () => tx('cash', 'c1', '2026-12-01')),
      ...repeat(4, () => tx('cash', 'c2', '2026-11-20')),
      ...repeat(3, () => tx('cash', 'c3', '2026-11-10')),
      ...repeat(2, () => tx('cash', 'c4', '2026-11-01')),
      ...repeat(1, () => tx('cash', 'c5', '2026-10-20')),
      ...repeat(9, () => tx('cash', 'c5', '2026-10-10')), // 62 days ago: excluded
      ...repeat(20, () => tx('cash', 'fees', '2026-12-01')),
      ...repeat(20, () => tx('cash', 'lentA', '2026-12-01')),
    ];
    expect(buildSnapshot(input({ transactions })).chips.expense).toEqual(['c1', 'c2', 'c3', 'c4']);
  });

  test('expense chips fall back to the first non-system categories when there is no history', () => {
    const s = buildSnapshot(input());
    expect(s.chips.expense).toEqual(['c1', 'c2', 'c3', 'c4']);
  });

  test('expense chips top up from the fallback when history is short', () => {
    const s = buildSnapshot(input({ transactions: [tx('cash', 'c3', '2026-12-01')] }));
    expect(s.chips.expense).toEqual(['c3', 'c1', 'c2', 'c4']);
  });

  test('income chips are Ready to Assign, then up to 3 non-system, non-Money-owed categories used by inflows in 60 days, by count', () => {
    const rate = cat('rate', 'gA', 50, { systemKey: 'fx_rate_change' });
    const transactions = [
      ...repeat(9, () => tx('cash', 'rate', '2026-12-01', 500)), // system: never a chip
      ...repeat(9, () => tx('cash', 'lentA', '2026-12-01', 500)), // Money owed: never a chip
      ...repeat(5, () => tx('cash', 'rta', '2026-12-01', 500)), // already first
      ...repeat(9, () => tx('cash', 'c5', '2026-12-01', -500)), // spending, not an inflow
      ...repeat(9, () => tx('cash', 'c5', '2026-10-01', 500)), // too old
      ...repeat(4, () => tx('cash', 'c2', '2026-12-01', 500)),
      ...repeat(3, () => tx('cash', 'c3', '2026-11-20', 500)),
      ...repeat(2, () => tx('cash', 'c1', '2026-11-01', 500)),
      ...repeat(1, () => tx('cash', 'c4', '2026-11-01', 500)),
      tx('cash', 'c4', '2026-12-01', 500, { kind: 'transfer' }), // not a normal transaction
    ];
    const s = buildSnapshot(input({ categories: [rta, rate, ...c, lentA], transactions }));
    expect(s.chips.income).toEqual(['rta', 'c2', 'c3', 'c1']);
    expect(buildSnapshot(input()).chips.income).toEqual(['rta']);
  });

  test('people.lent lists Money owed categories with the "Lent to " prefix removed; people.owe lists open liability accounts', () => {
    const accounts = [
      acct('cash', 1),
      acct('debt', 2, { type: 'liability', name: 'Ali' }),
      acct('old', 3, { type: 'liability', name: 'Old', closed: true }),
    ];
    const s = buildSnapshot(input({ accounts, balances: { cash: 1, debt: -5, old: 0 } }));
    expect(s.people.lent).toEqual([{ categoryId: 'lentA', name: 'Ali' }, { categoryId: 'lentB', name: 'Sara' }]);
    expect(s.people.owe).toEqual([{ accountId: 'debt', name: 'Ali' }]);
  });

  test('accounts exclude closed ones and carry formatted balances', () => {
    const accounts = [
      acct('usd', 2, { currency: 'USD', name: 'Dollars' }),
      acct('cash', 1, { name: 'Cash' }),
      acct('gone', 3, { closed: true }),
    ];
    const s = buildSnapshot(input({ accounts, balances: { cash: 133_000, usd: -4200, gone: 5 } }));
    expect(s.accounts).toEqual([
      { id: 'cash', name: 'Cash', currency: 'IQD', decimals: 0, type: 'cash', balanceText: 'IQD 133,000' },
      { id: 'usd', name: 'Dollars', currency: 'USD', decimals: 2, type: 'cash', balanceText: '−$42.00' },
    ]);
    expect(s.rtaText).toBe('IQD 250,000');
    expect(s.defaultAccountId).toBe('cash');
  });

  test('categories lists pickable ones only (not deleted or hidden) with group names', () => {
    const hidden = cat('hid', 'gA', 8, { hidden: true });
    const del = cat('del', 'gA', 9, { deleted: true });
    const s = buildSnapshot(input({ categories: [rta, hidden, del, c[0]] }));
    expect(s.categories.map((x) => x.id)).toEqual(['rta', 'c1']);
    expect(s.categories[1]).toEqual({ id: 'c1', name: 'c1', group: 'Everyday', systemKey: null, icon: null, color: defaultLook('c1', 'Everyday').color });
  });

  test('snapshot categories carry icon and resolved colour', () => {
    const own = cat('own', 'gA', 8, { icon: 'coffee', color: '#112233' });
    const none = cat('none', 'gA', 9);
    const s = buildSnapshot(input({ categories: [own, none] }));
    expect(s.categories[0]).toMatchObject({ id: 'own', icon: 'coffee', color: '#112233' });
    expect(s.categories[1]).toMatchObject({ id: 'none', icon: null, color: defaultLook('none', 'Everyday').color });
  });

  test('lastCategoryByLiability maps each liability to the category of its latest paid-back transfer', () => {
    const accounts = [acct('cash', 1), acct('d1', 2, { type: 'liability' }), acct('d2', 3, { type: 'liability' })];
    const paid = (to: string, cat: string | null, date: string, amount = -100) =>
      tx('cash', cat, date, amount, { kind: 'transfer', transferAccountId: to, transferPeerId: 'x' });
    const transactions = [
      paid('d1', 'c1', '2026-11-01'),
      paid('d1', 'c2', '2026-12-02'),
      paid('d1', 'c3', '2026-12-05'),
      paid('d2', null, '2026-12-03'),
      tx('d1', 'c4', '2026-12-09', 100, { kind: 'transfer', transferAccountId: 'cash' }), // liability side: ignored
    ];
    transactions[2] = { ...transactions[2], deleted: true };
    const s = buildSnapshot(input({ accounts, transactions, balances: {} }));
    expect(s.lastCategoryByLiability).toEqual({ d1: 'c2' });
  });

  test("showAmounts false replaces rtaText and every balanceText with '•••••'", () => {
    const s = buildSnapshot(input({ showAmounts: false }));
    expect(s.showAmounts).toBe(false);
    expect(s.rtaText).toBe('•••••');
    expect(s.accounts.every((a) => a.balanceText === '•••••')).toBe(true);
    expect(JSON.stringify(s)).not.toContain('133');
  });

  test('not seeded or no budget → ready false', () => {
    expect(buildSnapshot(input({ seeded: false })).ready).toBe(false);
    const none = buildSnapshot(input({ budgetId: null }));
    expect(none.ready).toBe(false);
    expect(none.budgetId).toBeNull();
    expect(buildSnapshot(input()).ready).toBe(true);
    expect(buildSnapshot(input()).writtenAt).toBe(NOW);
  });

  test('EMPTY_SNAPSHOT is not ready with empty lists', () => {
    expect(EMPTY_SNAPSHOT('t')).toMatchObject({
      v: 1, writtenAt: 't', ready: false, budgetId: null, accounts: [], categories: [],
      chips: { expense: [], income: [] }, people: { lent: [], owe: [] }, defaultAccountId: null, lastCategoryByLiability: {},
    });
  });
});
