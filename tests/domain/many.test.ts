import { inChunks, keptFromCategory, keptFromDelete, paymentsOf, peopleCategories, sortOut, totalsOf } from '../../src/domain/many';
import type { Account, Category, CategoryGroup, Transaction } from '../../src/domain/types';

const row = (id: string, over: Partial<Transaction> = {}): Transaction => ({
  id, budgetId: 'b', updatedAt: '', deleted: false, accountId: 'cash', date: '2026-12-01', time: null, amount: -1000, amountIqd: -1000, rateMilli: 1000,
  payeeId: null, categoryId: null, name: null, kind: 'normal', transferPeerId: null, transferAccountId: null, cleared: 'uncleared', approved: true,
  categorySource: 'manual', flag: null, scheduleId: null, ...over,
});
const out = row('out', { kind: 'transfer', transferPeerId: 'in', transferAccountId: 'usd', amount: -131_000 });
const back = row('in', { kind: 'transfer', transferPeerId: 'out', transferAccountId: 'cash', accountId: 'usd', amount: 100_00 });
const people = peopleCategories(
  [{ id: 'sara', groupId: 'owed' }, { id: 'food', groupId: 'daily' }] as Category[],
  [{ id: 'owed', name: 'Money owed' }, { id: 'daily', name: 'Everyday' }] as CategoryGroup[],
);

test('a transfer is one payment, whether one half or both are chosen; one without its other half too', () => {
  const byId = new Map([out, back].map((t) => [t.id, t]));
  expect(paymentsOf([back], byId)).toEqual([[back, out]]);
  expect(paymentsOf([out, row('a'), back], byId)).toEqual([[out, back], [row('a')]]);
  expect(paymentsOf([out], new Map())).toEqual([[out]]);
});

test('what Delete leaves alone: reconciled payments, by either half, and what the app wrote itself', () => {
  expect(keptFromDelete([row('a')])).toBeNull();
  expect(keptFromDelete([out, back])).toBeNull();
  expect(keptFromDelete([row('a', { cleared: 'reconciled' })])).toBe('reconciled');
  expect(keptFromDelete([out, { ...back, cleared: 'reconciled' }])).toBe('reconciled');
  expect(keptFromDelete([row('a', { kind: 'adjustment' })])).toBe('automatic');
  expect(keptFromDelete([row('a', { kind: 'revaluation', cleared: 'reconciled' })])).toBe('automatic');
});

test('what Category leaves alone; Ready to Assign takes no spending', () => {
  const why = (over: Partial<Transaction>, isRta = false) => keptFromCategory([row('a', over)], people, isRta);
  expect(why({})).toBeNull();
  expect(why({ categoryId: 'food', cleared: 'reconciled', approved: false, categorySource: 'captured' })).toBeNull();
  expect(why({ kind: 'transfer' })).toBe('transfer');
  expect(why({ kind: 'split' })).toBe('split');
  // The form has a category for one that pays or takes a debt, whether or not it has one.
  const owing = new Set(['ali', 'bank']);
  const between = (accountId: string, transferAccountId: string) => keptFromCategory([row('a', { kind: 'transfer', accountId, transferAccountId })], people, false, owing);
  expect([between('cash', 'ali'), between('ali', 'cash'), between('ali', 'bank'), between('cash', 'usd')]).toEqual(['debt', 'debt', 'transfer', 'transfer']);
  expect(why({ kind: 'adjustment' })).toBe('automatic');
  expect(why({ categoryId: 'sara' })).toBe('loan');
  expect(why({ amount: 0 })).toBe('empty');
  expect(why({}, true)).toBe('spending');
  expect(why({ amount: 5 }, true)).toBeNull();
});

test('sorted by what happens to them, and counted', () => {
  const sorted = sortOut([[row('a')], [row('b', { kind: 'split' })], [row('c', { kind: 'split' })], [out, back]], (p) => keptFromCategory(p, people));
  expect(sorted).toEqual({ todo: [[row('a')]], kept: { split: 2, transfer: 1 } });
});

test('totals: each currency by itself, in whole minor units, and transfers apart', () => {
  const accounts = [{ id: 'cash', currency: 'IQD' }, { id: 'usd', currency: 'USD' }] as Account[];
  expect(totalsOf([[row('a')], [row('b', { amount: 250 })], [row('c', { accountId: 'usd', amount: -10_01 })], [back, out]], accounts)).toEqual({
    net: [{ currency: 'IQD', amount: -750 }, { currency: 'USD', amount: -1001 }],
    moved: [{ currency: 'IQD', amount: 131_000 }],
    transfers: 1,
  });
});

test('chunks never cut a payment in two', () => {
  expect(inChunks([1, 2, 2, 1, 5, 1], 3, (n) => n)).toEqual([[1, 2], [2, 1], [5], [1]]);
  expect(inChunks([], 3)).toEqual([]);
});
