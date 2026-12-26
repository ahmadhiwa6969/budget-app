/**
 * @jest-environment node
 */
import { createMemoryRepository } from '../../src/data/memoryRepository';
import { NOT_ITS_PHOTOS, UndoRefused } from '../../src/data/deletion';
import { createReceiptServices } from '../../src/data/receiptServices';
import { ALL_TABLES, type TableName } from '../../src/data/repository';
import { createServices } from '../../src/data/services';
import { editable } from '../../src/data/serviceUtils';
import { computeBudget } from '../../src/domain/budget';
import { parseReceipts } from '../../src/domain/receipts';
import type { Account, Assignment, BudgetSetting, Category, CategoryGroup, Subtransaction, Transaction } from '../../src/domain/types';
import { addPerson, writeLoan } from '../../src/features/transactions/loan';
import { buildSnapshot } from '../../src/features/widgets/snapshot';
import { BUDGET, emptyBudget, fullBudget } from '../support/fullBudget';
import { contentOf, type PgServer, pgServer, phone } from '../support/pgServer';
import { piecemeal } from '../support/piecemeal';

const D = '2026-12-20';
const RATES: Record<string, number> = { USD: 1_500_000, EUR: 1_600_000 };
const photoId = (n: number) => `01900000-0000-7000-8000-0000000d000${n}`;
const photo = (n: number, transactionId: string) => ({ id: photoId(n), transactionId, size: 300_000, width: 1200, height: 1600 });

const makers = {
  phone: async () => {
    const b = await emptyBudget();
    return { repo: b.repo, cut: null, inner: b.repo };
  },
  memory: async () => {
    const repo = createMemoryRepository(BUDGET);
    return { repo, cut: null, inner: repo };
  },
  web: async () => {
    const inner = createMemoryRepository(BUDGET);
    const { repo, cut } = piecemeal(inner);
    return { repo, cut, inner };
  },
};
type Place = keyof typeof makers;

async function world(place: Place) {
  const { repo, cut, inner } = await makers[place]();
  const s = createServices(repo, (c) => RATES[c] ?? 1000);
  const r = createReceiptServices(repo);
  if (!(await repo.list('categories')).length) await s.seedBudget('Home', ['Groceries', 'Fuel', 'Rent']);
  const cats = await repo.list<Category>('categories');
  const cat = (name: string) => (cats.find((c) => c.name === name) ?? cats.find((c) => c.systemKey === name))!.id;
  const account = (name: string, type: Account['type'], currency: Account['currency'] = 'IQD') => s.createAccount({ name, type, currency, startingBalance: 100_000 });
  const cash = await account('Cash', 'cash');
  const card = await account('Card', 'card');
  const usd = await account('Dollars', 'wallet', 'USD');
  const ali = await account('Ali', 'liability');
  /** Everything the owner can see: every live row, the budget, the balances and the widgets. */
  const all = async () => {
    const list = <T>(t: TableName) => inner.list<T>(t);
    const rows = await contentOf((t) => list(t));
    const accounts = await list<Account>('accounts');
    const categories = await list<Category>('categories');
    const transactions = await list<Transaction>('transactions');
    const budget = computeBudget(
      { accounts, categories, transactions, subtransactions: await list<Subtransaction>('subtransactions'), assignments: await list<Assignment>('assignments') },
      '2026-12',
    );
    const balances = Object.fromEntries(accounts.map((a) => [a.id, transactions.filter((t) => t.accountId === a.id).reduce((n, t) => n + t.amount, 0)]));
    // What was written last decides what the widgets offer first, and an undo is a write.
    const { defaultAccountId: _d, lastCategoryByLiability: _l, ...widgets } = buildSnapshot({
      budgetId: BUDGET, seeded: true, showAmounts: true, accounts, categories, groups: await list<CategoryGroup>('category_groups'), transactions,
      rtaIqd: budget.readyToAssign, balances, now: '2026-12-21T10:00:00.000Z',
    });
    return { rows, budget, balances, widgets };
  };
  /** Deletes and brings back; returns the rows that were gone. */
  const thereAndBack = async (id: string, opts?: { force?: boolean }) => {
    const before = await all();
    const deletion = await s.deleteTransaction(id, opts);
    const without = await all();
    expect(without).not.toEqual(before);
    await s.undoDeletion(deletion);
    expect(await all()).toEqual(before);
    const ids = (w: typeof before, t: string) => w.rows[t].map((x) => x.id);
    return Object.fromEntries(ALL_TABLES.map((t) => [t, ids(before, t).filter((x) => !ids(without, t).includes(x)).length]).filter(([, n]) => n));
  };
  return { repo, inner, cut, s, r, cat, cash, card, usd, ali, all, thereAndBack };
}

describe.each(Object.keys(makers) as Place[])('a deleted payment comes back exactly as it was: %s', (place) => {
  test('a plain one, with all that is known of it', async () => {
    const w = await world(place);
    const t = await w.s.addTransaction({ accountId: w.usd.id, date: D, time: '09:05', amount: -10_01, payeeName: 'Hiwa Market', categoryId: w.cat('Groceries'), name: 'خبز', rateMilli: 1_333_333 });
    await w.s.updateTransaction(t.id, { flag: 'flag', cleared: 'cleared' });
    expect(await w.thereAndBack(t.id)).toEqual({ transactions: 1 });
  });

  test('income, one without a category, and a reconciled one that was deleted anyway', async () => {
    const w = await world(place);
    const pay = await w.s.addTransaction({ accountId: w.card.id, date: D, amount: 1_500_000, categoryId: w.cat('rta') });
    const bare = await w.s.addTransaction({ accountId: w.cash.id, date: D, amount: -750 });
    await w.s.updateTransaction(bare.id, { cleared: 'reconciled' });
    expect(await w.thereAndBack(pay.id)).toEqual({ transactions: 1 });
    await expect(w.s.deleteTransaction(bare.id)).rejects.toThrow('reconciled');
    expect(await w.thereAndBack(bare.id, { force: true })).toEqual({ transactions: 1 });
  });

  test('a split with a photo: its parts and its photo too', async () => {
    const w = await world(place);
    const t = await w.s.addTransaction({
      accountId: w.usd.id, date: D, amount: -10_00, payeeName: 'Mall', rateMilli: 1_333_337,
      splits: [{ categoryId: w.cat('Groceries'), amount: -3_33, name: 'veg' }, { categoryId: w.cat('Fuel'), amount: -3_33 }, { categoryId: w.cat('Rent'), amount: -3_34 }],
    });
    await w.r.addReceipt(photo(1, t.id));
    expect(await w.thereAndBack(t.id)).toEqual({ transactions: 1, subtransactions: 3, budget_settings: 1 });
  });

  test.each(['from', 'to'] as const)('a transfer with a fee, deleted from its "%s" side: both halves', async (side) => {
    const w = await world(place);
    const rows = await w.s.addTransfer({ fromAccountId: w.cash.id, toAccountId: w.card.id, amount: 40_000, fee: 500, date: D, name: 'move' });
    const [from, to, fee] = rows;
    expect(await w.thereAndBack(side === 'from' ? from.id : to.id)).toEqual({ transactions: 2 });
    // The fee is a payment of its own: it was never deleted with the transfer, and comes back by itself.
    expect(await w.thereAndBack(fee.id)).toEqual({ transactions: 1 });
  });

  test('an exchange, and what a captured payment that became a transfer took along: its photo', async () => {
    const w = await world(place);
    const [out] = await w.s.addTransfer({ fromAccountId: w.cash.id, toAccountId: w.usd.id, amount: 100_000, receivedAmount: 67_57, date: D });
    expect(await w.thereAndBack(out.id)).toEqual({ transactions: 2 });
    const t = await w.s.addTransaction({ accountId: w.card.id, date: D, amount: -6_000, approved: false, categorySource: 'captured' });
    await w.r.addReceipt(photo(1, t.id));
    const [leg] = await w.s.replaceWithTransfer(t.id, { fromAccountId: w.card.id, toAccountId: w.cash.id, amount: 6_000, date: D, approved: false, categorySource: 'captured' });
    expect(await w.thereAndBack(leg.id)).toEqual({ transactions: 2, budget_settings: 1 });
  });

  test('loans: lent by category, borrowed, and paid back', async () => {
    const w = await world(place);
    const sara = await addPerson(w.repo, w.s, 'lent', 'Sara', 'IQD');
    const received = (_f: Account, _t: Account, amount: number) => amount;
    const loan = async (o: object) => {
      const had = new Set((await w.repo.list<Transaction>('transactions')).map((t) => t.id));
      await writeLoan(w.repo, w.s, { amount: 5_000, accountId: w.cash.id, date: D, received, ...o } as Parameters<typeof writeLoan>[2]);
      return (await w.repo.list<Transaction>('transactions')).filter((t) => !had.has(t.id));
    };
    const lent = await loan({ kind: 'lent', personId: sara });
    const borrowed = await loan({ kind: 'borrowed', personId: w.ali.id });
    const paid = await loan({ kind: 'paidBack', personId: w.ali.id, categoryId: w.cat('Fuel') });
    expect([lent.length, borrowed.length, paid.length]).toEqual([1, 2, 2]);
    for (const [rows, n] of [[lent, 1], [borrowed, 2], [paid, 2]] as const) for (const t of rows) expect(await w.thereAndBack(t.id)).toEqual({ transactions: n });
  });

  test('a scheduled one: it stays entered once, whether it is deleted or back', async () => {
    const w = await world(place);
    const plan = await w.s.createSchedule({ accountId: w.cash.id, categoryId: w.cat('Rent'), amount: -15_000, rule: { freq: 'month', every: 1 }, startDate: D, remind: false }, D);
    await w.s.autoEnterDue(D);
    const entered = (await w.repo.list<Transaction>('transactions')).filter((t) => t.scheduleId === plan.id);
    expect(entered).toHaveLength(1);
    expect(await w.thereAndBack(entered[0].id)).toEqual({ transactions: 1 });
    await w.s.autoEnterDue(D);
    expect((await w.repo.list<Transaction>('transactions')).filter((t) => t.scheduleId === plan.id)).toEqual([{ ...entered[0], updatedAt: expect.any(String) }]);
  });

  test('what was deleted before, and separately, stays deleted', async () => {
    const w = await world(place);
    const parts = [{ categoryId: w.cat('Groceries'), amount: -1_000 }, { categoryId: w.cat('Fuel'), amount: -2_000 }, { categoryId: w.cat('Rent'), amount: -3_000 }];
    const t = await w.s.addTransaction({ accountId: w.cash.id, date: D, amount: -6_000, splits: parts });
    const subs = await w.repo.list<Subtransaction>('subtransactions', { transactionId: t.id });
    await w.s.replaceSplits(t.id, { amount: -3_000, splits: parts.slice(0, 2).map((p) => ({ ...p, id: subs.find((x) => x.amount === p.amount)!.id })) });
    for (const n of [1, 2]) await w.r.addReceipt(photo(n, t.id));
    await w.r.removeReceipt(photoId(1));
    expect(await w.thereAndBack(t.id)).toEqual({ transactions: 1, subtransactions: 2, budget_settings: 1 });
    expect(parseReceipts(await w.repo.list<BudgetSetting>('budget_settings')).map((x) => x.id)).toEqual([photoId(2)]);
    // Half a transfer whose other half is long gone (another device did that) is a deletion of one row.
    const [from, to] = await w.s.addTransfer({ fromAccountId: w.cash.id, toAccountId: w.card.id, amount: 40_000, date: D });
    await w.repo.softDelete('transactions', to.id);
    expect(await w.thereAndBack(from.id)).toEqual({ transactions: 1 });
    expect(await w.repo.get('transactions', to.id)).toBeNull();
  });

  test('each row is newer than its deletion, and undoing twice changes nothing more', async () => {
    const w = await world(place);
    const [from, to] = await w.s.addTransfer({ fromAccountId: w.cash.id, toAccountId: w.card.id, amount: 40_000, date: D });
    const deletion = await w.s.deleteTransaction(from.id);
    const gone = await Promise.all([from, to].map((t) => w.inner.getIncludingDeleted<Transaction>('transactions', t.id)));
    await w.s.undoDeletion(deletion);
    const back = await w.repo.list<Transaction>('transactions');
    for (const g of gone) expect(back.find((t) => t.id === g!.id)!.updatedAt > g!.updatedAt).toBe(true);
    await w.s.undoDeletion(deletion);
    expect(await w.repo.list<Transaction>('transactions')).toEqual(back);
  });

  test('a closed or deleted account, or a deleted category: says so in plain words, and nothing comes back', async () => {
    const w = await world(place);
    const rent = w.cat('Rent');
    const refused = async (id: string, meanwhile: () => Promise<unknown>, why: string) => {
      const deletion = await w.s.deleteTransaction(id);
      await meanwhile();
      const before = await w.all();
      const e = await w.s.undoDeletion(deletion).catch((x) => x);
      expect(e).toBeInstanceOf(UndoRefused);
      expect(e.message).toBe(why);
      expect(await w.all()).toEqual(before);
    };
    const t = await w.s.addTransaction({ accountId: w.cash.id, date: D, amount: -100, categoryId: rent });
    const split = await w.s.addTransaction({ accountId: w.cash.id, date: D, amount: -200, splits: [{ categoryId: rent, amount: -50 }, { categoryId: w.cat('Fuel'), amount: -150 }] });
    const [, to] = await w.s.addTransfer({ fromAccountId: w.cash.id, toAccountId: w.card.id, amount: 100_000 - 200_000 + 101_000, date: D });
    const other = await w.s.createAccount({ name: 'Spare', type: 'cash', currency: 'IQD', startingBalance: 0 });
    const spare = await w.s.addTransaction({ accountId: other.id, date: D, amount: -5 });
    const card = (await w.repo.get<Account>('accounts', w.card.id))!;
    await refused(to.id, () => w.repo.upsert<Account>('accounts', { ...editable(card), closed: true }), "This payment can't be brought back: Card is closed now.");
    await refused(spare.id, () => w.s.deleteAccount(other.id), "This payment can't be brought back: Spare was deleted.");
    await refused(t.id, () => w.repo.softDelete('categories', rent), "This payment can't be brought back: its category Rent was deleted.");
    await w.repo.upsert('categories', editable((await w.repo.getIncludingDeleted<Category>('categories', rent))!));
    await refused(split.id, () => w.repo.softDelete('categories', rent), "This payment can't be brought back: its category Rent was deleted.");
  });

  test('an account that was closed before the deletion is no obstacle', async () => {
    const w = await world(place);
    const t = await w.s.addTransaction({ accountId: w.card.id, date: D, amount: -100 });
    await w.repo.upsert<Account>('accounts', { ...editable((await w.repo.get<Account>('accounts', w.card.id))!), closed: true });
    expect(await w.thereAndBack(t.id)).toEqual({ transactions: 1 });
  });

  test('a payment that another device brought back with other money is left as it is', async () => {
    const w = await world(place);
    const [from, to] = await w.s.addTransfer({ fromAccountId: w.cash.id, toAccountId: w.card.id, amount: 4_000, date: D });
    const deletion = await w.s.deleteTransaction(from.id);
    await w.repo.upsertMany<Transaction>('transactions', [{ ...editable(from), amount: -5_000, amountIqd: -5_000 }, { ...editable(to), amount: 5_000, amountIqd: 5_000 }]);
    const before = await w.all();
    await expect(w.s.undoDeletion(deletion)).rejects.toThrow(new UndoRefused('This payment was changed on another device meanwhile, so it is left as it is there.'));
    expect(await w.all()).toEqual(before);
  });
});

describe.each(Object.keys(makers) as Place[])('a split that another device changed before it heard of the deletion: %s', (place) => {
  const setUp = async () => {
    const w = await world(place);
    const t = await w.s.addTransaction({ accountId: w.cash.id, date: D, amount: -300, splits: [{ categoryId: w.cat('Fuel'), amount: -100 }, { categoryId: w.cat('Rent'), amount: -200 }] });
    const before = await w.all();
    const deletion = await w.s.deleteTransaction(t.id);
    const [fuel] = deletion.subtransactions.filter((p) => p.amount === -100);
    /** What arrives from there: the payment, and the one part. */
    const arrives = (part: Partial<Subtransaction>, payment: Partial<Transaction> = {}) => Promise.all([
      w.repo.upsert<Transaction>('transactions', { ...editable(deletion.transactions[0]), ...payment }),
      w.repo.upsert<Subtransaction>('subtransactions', { ...editable(fuel), ...part }),
    ]);
    return { w, t, before, deletion, fuel, arrives };
  };

  test('the missing parts come back, the other category stays, and it adds up; also when the old category is gone', async () => {
    const { w, t, before, deletion, fuel, arrives } = await setUp();
    await arrives({ categoryId: w.cat('Groceries') }, { name: 'note from there' });
    await w.repo.softDelete('categories', w.cat('Fuel'));
    await w.s.undoDeletion(deletion);
    const parts = await w.repo.list<Subtransaction>('subtransactions', { transactionId: t.id });
    expect(parts.map((p) => [p.id === fuel.id, p.categoryId, p.amount]).sort()).toEqual([[false, w.cat('Rent'), -200], [true, w.cat('Groceries'), -100]]);
    const now = await w.repo.get<Transaction>('transactions', t.id);
    expect(now).toMatchObject({ name: 'note from there', amount: -300 });
    expect([parts.reduce((n, p) => n + p.amount, 0), parts.reduce((n, p) => n + p.amountIqd, 0)]).toEqual([now!.amount, now!.amountIqd]);
    expect((await w.all()).balances).toEqual(before.balances);
    expect((await w.all()).budget.needsCategory).toBe(0);
  });

  test.each<[string, Partial<Subtransaction>, Partial<Transaction>]>([
    ['another amount of the part', { amount: -50, amountIqd: -50 }, {}],
    ['another amount in dinars only', { amountIqd: -99 }, {}],
    ['another amount of the payment', {}, { amount: -400, amountIqd: -400 }],
    ['a part that the deletion never saw', { id: '01900000-0000-7000-8000-0000000d0099' }, {}],
  ])('%s: it is left as it is there', async (_, part, payment) => {
    const { w, deletion, arrives } = await setUp();
    await arrives(part, payment);
    const before = await w.all();
    await expect(w.s.undoDeletion(deletion)).rejects.toThrow(new UndoRefused('This payment was changed on another device meanwhile, so it is left as it is there.'));
    expect(await w.all()).toEqual(before);
  });
});

test('every payment of a full budget', async () => {
  const { repo, services: s } = await fullBudget();
  const content = () => contentOf((t) => repo.list(t));
  const before = await content();
  const rows = (await repo.list<Transaction>('transactions')).filter((t) => t.kind !== 'revaluation');
  expect(new Set(rows.map((t) => t.kind))).toEqual(new Set(['normal', 'split', 'transfer', 'adjustment']));
  for (const t of rows) {
    const deletion = await s.deleteTransaction(t.id, { force: true });
    await s.undoDeletion(deletion);
  }
  expect(await content()).toEqual(before);
}, 60_000);

test('on the phone a write that fails in the middle of an undo leaves nothing behind', async () => {
  const w = await world('phone');
  const t = await w.s.addTransaction({ accountId: w.cash.id, date: D, amount: -300, splits: [{ categoryId: w.cat('Fuel'), amount: -100 }, { categoryId: w.cat('Rent'), amount: -200 }] });
  await w.r.addReceipt(photo(1, t.id));
  const deletion = await w.s.deleteTransaction(t.id);
  const before = await w.all();
  const full = { ...deletion, receipts: [{ ...deletion.receipts[0], key: null as unknown as string }] };
  await expect(w.s.undoDeletion(full)).rejects.toThrow();
  expect(await w.all()).toEqual(before);
  await w.s.undoDeletion(deletion);
  expect((await w.repo.list<Transaction>('transactions')).map((x) => x.id)).toContain(t.id);
});

describe('on the web, where any write can be the last', () => {
  const cuts = [1, 2, 3, 4].flatMap((at) => [[at, false], [at, true]] as const);
  const twoLegs = async (w: Awaited<ReturnType<typeof world>>) => (await w.s.addTransfer({ fromAccountId: w.cash.id, toAccountId: w.card.id, amount: 40_000, date: D }))[0].id;
  const splitWithPhotos = async (w: Awaited<ReturnType<typeof world>>) => {
    const t = await w.s.addTransaction({ accountId: w.cash.id, date: D, amount: -300, splits: [{ categoryId: w.cat('Fuel'), amount: -100 }, { categoryId: w.cat('Rent'), amount: -200 }] });
    for (const n of [1, 2]) await w.r.addReceipt(photo(n, t.id));
    return t.id;
  };

  test.each(cuts)('an undo that is cut at write %i (written: %s) shows no half payment, and works the second time', async (at, isWritten) => {
    for (const make of [twoLegs, splitWithPhotos]) {
      const w = await world('web');
      const id = await make(w);
      const before = await w.all();
      const deletion = await w.s.deleteTransaction(id);
      const without = await w.all();
      Object.assign(w.cut!, { at, isWritten, n: 0 });
      const e = await w.s.undoDeletion(deletion).then(() => null, (x: Error) => x);
      w.cut!.at = Infinity;
      const now = await w.all();
      // The money is either as before the deletion or as after it.
      expect([before, without].map((x) => ({ b: x.balances, m: x.budget }))).toContainEqual({ b: now.balances, m: now.budget });
      if (e) expect(e.message === NOT_ITS_PHOTOS).toBe(now.rows.transactions.length === before.rows.transactions.length && make === splitWithPhotos && at > 2);
      await w.s.undoDeletion(deletion);
      expect(await w.all()).toEqual(before);
    }
  });

  describe('the payment is back, but not its photos', () => {
    const setUp = async () => {
      const w = await world('web');
      const id = await splitWithPhotos(w);
      const deletion = await w.s.deleteTransaction(id);
      Object.assign(w.cut!, { at: 3, isWritten: false, n: 0 });
      await expect(w.s.undoDeletion(deletion)).rejects.toThrow(NOT_ITS_PHOTOS);
      w.cut!.at = Infinity;
      const photos = async () => parseReceipts(await w.repo.list<BudgetSetting>('budget_settings')).map((r) => r.id).sort();
      expect(await photos()).toEqual([]);
      return { w, id, deletion, photos };
    };

    test('it was edited meanwhile: trying again brings the photos and leaves the rest', async () => {
      const { w, id, deletion, photos } = await setUp();
      await w.s.replaceSplits(id, { amount: -500, splits: [{ categoryId: w.cat('Groceries'), amount: -400 }, { categoryId: w.cat('Rent'), amount: -100 }] });
      const { rows } = await w.all();
      await w.s.undoDeletion(deletion);
      expect(await photos()).toEqual([photoId(1), photoId(2)]);
      const now = (await w.all()).rows;
      expect([now.transactions, now.subtransactions]).toEqual([rows.transactions, rows.subtransactions]);
    });

    test('it was deleted again, or has other photos by now: says so, and brings none', async () => {
      const one = await setUp();
      for (const n of [3, 4]) await one.w.r.addReceipt(photo(n, one.id));
      await expect(one.w.s.undoDeletion(one.deletion)).rejects.toThrow(new UndoRefused('The payment has other photos now, so the deleted ones stay deleted.'));
      expect(await one.photos()).toEqual([photoId(3), photoId(4)]);
      const two = await setUp();
      await two.w.s.deleteTransaction(two.id);
      await expect(two.w.s.undoDeletion(two.deletion)).rejects.toThrow(new UndoRefused('The payment was deleted again, and its photos with it.'));
      expect(await two.photos()).toEqual([]);
    });
  });

  test.each(cuts)('a deletion that is cut at write %i (written: %s) never leaves half a transfer or a split without parts', async (at, isWritten) => {
    for (const make of [twoLegs, splitWithPhotos]) {
      const w = await world('web');
      const id = await make(w);
      const before = await w.all();
      Object.assign(w.cut!, { at, isWritten, n: 0 });
      const deletion = await w.s.deleteTransaction(id).catch(() => null);
      w.cut!.at = Infinity;
      const live = (await w.inner.list<Transaction>('transactions')).filter((t) => t.kind !== 'adjustment');
      // Only the first write can fail it: after that the payment is gone, and what is left of it counts nowhere.
      expect(deletion === null).toBe(at === 1);
      expect(live.length === 0).toBe(at > 1 || isWritten);
      if (live.length) expect(await w.all()).toEqual(before);
      if (!deletion) continue;
      await w.s.undoDeletion(deletion);
      expect(await w.all()).toEqual(before);
    }
  });
});

describe('with the server', () => {
  let server: PgServer;
  beforeAll(async () => void (server = await pgServer()), 60_000);
  beforeEach(() => server.restart(), 20_000);
  afterAll(() => server.close());

  test('the other device recategorises a part of a split before it hears of the deletion: after the undo both have it whole, with that category', async () => {
    const mine = await phone(server, BUDGET);
    await mine.services.seedBudget('Home', ['Groceries', 'Fuel', 'Rent']);
    const a = await mine.services.createAccount({ name: 'Cash', type: 'cash', currency: 'IQD', startingBalance: 0 });
    const cat = async (name: string) => (await mine.repo.list<Category>('categories')).find((c) => c.name === name)!.id;
    const split = await mine.services.addTransaction({ accountId: a.id, date: D, amount: -300, splits: [{ categoryId: await cat('Fuel'), amount: -100 }, { categoryId: await cat('Rent'), amount: -200 }] });
    const other = await phone(server, BUDGET);
    await mine.sync();
    await other.sync();
    const deletion = await mine.services.deleteTransaction(split.id);
    await mine.sync();
    const parts = await other.repo.list<Subtransaction>('subtransactions', { transactionId: split.id });
    const groceries = await cat('Groceries');
    await other.services.replaceSplits(split.id, { amount: -300, splits: parts.map((p) => ({ id: p.id, amount: p.amount, categoryId: p.amount === -100 ? groceries : p.categoryId! })) });
    await other.sync();
    await mine.sync();
    expect(await mine.repo.list('subtransactions', { transactionId: split.id })).toHaveLength(1); // half of it
    await mine.services.undoDeletion(deletion);
    await mine.sync();
    await other.sync();
    for (const d of [mine, other]) {
      const now = await d.repo.list<Subtransaction>('subtransactions', { transactionId: split.id });
      expect(now.map((p) => [p.amount, p.categoryId]).sort()).toEqual([[-100, groceries], [-200, await cat('Rent')]]);
      expect(await d.repo.get<Transaction>('transactions', split.id)).toMatchObject({ amount: -300 });
    }
  });

  test.each([true, false])('the undo wins on the other device (deletion synced first: %s)', async (isSynced) => {
    const mine = await phone(server, BUDGET);
    await mine.services.seedBudget('Home', ['Groceries', 'Fuel']);
    const [a, b] = await Promise.all(['Cash', 'Card'].map((name) => mine.services.createAccount({ name, type: 'cash', currency: 'IQD', startingBalance: 0 })));
    const cats = (await mine.repo.list<Category>('categories')).filter((c) => !c.systemKey);
    const [leg] = await mine.services.addTransfer({ fromAccountId: a.id, toAccountId: b.id, amount: 5_000, fee: 250, date: D });
    const split = await mine.services.addTransaction({ accountId: a.id, date: D, amount: -300, splits: [{ categoryId: cats[0].id, amount: -100 }, { categoryId: cats[1].id, amount: -200 }] });
    await createReceiptServices(mine.repo).addReceipt(photo(1, split.id));
    const other = await phone(server, BUDGET);
    await mine.sync();
    await other.sync();
    const before = await contentOf((t) => other.repo.list(t));
    const deletions = [await mine.services.deleteTransaction(leg.id), await mine.services.deleteTransaction(split.id)];
    if (isSynced) {
      await mine.sync();
      await other.sync();
      expect((await contentOf((t) => other.repo.list(t))).transactions).toHaveLength(before.transactions.length - 3);
    }
    for (const d of deletions) await mine.services.undoDeletion(d);
    await mine.sync();
    await other.sync();
    expect(await contentOf((t) => other.repo.list(t))).toEqual(before);
    expect(await contentOf((t) => mine.repo.list(t))).toEqual(before);
    expect(await contentOf((t) => server.rows(t))).toEqual(before);
  });
});
