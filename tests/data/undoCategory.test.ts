/**
 * @jest-environment node
 */
// Undo of a category's deletion or merge, and of a group's deletion.
import { UndoRefused } from '../../src/data/deletion';
import { editable } from '../../src/data/serviceUtils';
import type { Assignment, Category, CategoryGroup, Transaction } from '../../src/domain/types';
import { BUDGET, fullBudget } from '../support/fullBudget';
import { contentOf, type PgServer, pgServer, phone } from '../support/pgServer';
import { D, PLACES, type Place, world } from '../support/world';

const M = '2026-12';

/** Fuel has all that a category can have; some of it Rent has too. */
async function used(place: Place) {
  const w = await world(place);
  const { s, cat, cash, usd, ali } = w;
  const fuel = cat('Fuel');
  const rent = cat('Rent');
  await s.updateCategory(fuel, { target: { type: 'weekly', amount: 25_000, weekday: 3 }, icon: 'truck', color: '#123456' });
  const plain = await s.addTransaction({ accountId: cash.id, date: D, amount: -7_000, payeeName: 'Station', categoryId: fuel });
  const dollars = await s.addTransaction({ accountId: usd.id, date: '2026-11-03', amount: -12_50, categoryId: fuel, rateMilli: 1_333_337 });
  const split = await s.addTransaction({ accountId: cash.id, date: D, amount: -300, splits: [{ categoryId: fuel, amount: -100, name: 'oil' }, { categoryId: rent, amount: -200 }] });
  const [debt] = await s.addTransfer({ fromAccountId: cash.id, toAccountId: ali.id, amount: 5_000, date: D, categoryId: fuel });
  const reconciled = await s.addTransaction({ accountId: cash.id, date: D, amount: -450, categoryId: fuel });
  await s.updateTransaction(reconciled.id, { cleared: 'reconciled' });
  const theirs = await s.addTransaction({ accountId: cash.id, date: D, amount: -40, payeeName: 'Landlord', categoryId: rent });
  const plan = await s.createSchedule({ accountId: cash.id, categoryId: fuel, amount: -15_000, rule: { freq: 'month', every: 1 }, startDate: '2027-01-05', remind: false }, D);
  await s.saveFavourite({ name: 'Tank', mode: 'expense', amount: 5_000, accountId: cash.id, payeeId: null, categoryId: fuel, memo: null });
  await s.assign(fuel, '2026-10', 1_000);
  await s.assign(fuel, M, 40_000);
  await s.assign(rent, M, 9_000);
  await s.assign(fuel, '2027-01', -500);
  /** Everything, but a row that assigns nothing is as good as none. */
  const figures = async () => {
    const { rows, ...rest } = await w.all();
    return { ...rest, rows: { ...rows, assignments: rows.assignments.filter((a) => a.amountIqd !== 0) } };
  };
  const category = async (id: string) => (await w.inner.get<Transaction>('transactions', id))!.categoryId;
  return { ...w, fuel, rent, plain, dollars, split, debt, reconciled, theirs, plan, figures, category };
}
type World = Awaited<ReturnType<typeof used>>;
const patch = async (w: World, id: string, over: Partial<Transaction>) => w.inner.upsert<Transaction>('transactions', { ...editable((await w.inner.get<Transaction>('transactions', id))!), ...over });

describe.each(PLACES)('%s', (place) => {
  test.each(['deleteCategory', 'mergeCategories'] as const)('%s moves everything, and Undo brings all of it back exactly', async (action) => {
    const w = await used(place);
    const before = await w.figures();
    const done = await w.s[action](w.fuel, w.rent);
    const now = await w.figures();
    // Only the favourite still names it.
    for (const [table, rows] of Object.entries(now.rows)) if (table !== 'budget_settings') expect(JSON.stringify(rows)).not.toContain(w.fuel);
    expect(now.rows.assignments.map((a) => [a.categoryId, a.month, a.amountIqd]).sort()).toEqual([[w.rent, '2026-10', 1_000], [w.rent, M, 49_000], [w.rent, '2027-01', -500]].sort());
    expect(await w.s.undoCategoryDeletion(done)).toEqual({ changed: 0 });
    expect(await w.figures()).toEqual(before);
    expect(await w.s.undoCategoryDeletion(done)).toEqual({ changed: 0 });
    expect(await w.figures()).toEqual(before);
  });

  test('an empty category', async () => {
    const w = await used(place);
    const before = await w.figures();
    const done = await w.s.deleteCategory(w.cat('Groceries'), w.rent);
    await w.s.undoCategoryDeletion(done);
    expect(await w.figures()).toEqual(before);
  });

  test('an assigned amount was changed since: nothing at all is undone, and it says which', async () => {
    const w = await used(place);
    const done = await w.s.deleteCategory(w.fuel, w.rent);
    await w.s.assign(w.rent, '2026-10', 3);
    const after = await w.figures();
    const undo = w.s.undoCategoryDeletion(done);
    await expect(undo).rejects.toThrow("The amount for Rent was changed meanwhile, so this isn't undone.");
    await expect(undo).rejects.toBeInstanceOf(UndoRefused);
    expect(await w.figures()).toEqual(after);
  });

  test('payments: one that got another category since keeps it and is counted, a new one stays, a deleted one stays deleted, a new amount stays', async () => {
    const w = await used(place);
    const done = await w.s.deleteCategory(w.fuel, w.rent);
    await patch(w, w.plain.id, { categoryId: w.cat('Groceries') });
    await patch(w, w.reconciled.id, { amount: -451, amountIqd: -451 });
    await w.s.deleteTransaction(w.dollars.id);
    const fresh = await w.s.addTransaction({ accountId: w.cash.id, date: D, amount: -1, categoryId: w.rent });
    expect(await w.s.undoCategoryDeletion(done)).toEqual({ changed: 1 });
    expect(await Promise.all([w.plain, w.reconciled, fresh, w.debt, w.theirs].map((t) => w.category(t.id)))).toEqual([w.cat('Groceries'), w.fuel, w.rent, w.fuel, w.rent]);
    expect(await w.inner.get<Transaction>('transactions', w.reconciled.id)).toMatchObject({ amount: -451 });
    expect(await w.inner.get('transactions', w.dollars.id)).toBeNull();
    expect(await w.inner.get<Category>('categories', w.fuel)).toMatchObject({ name: 'Fuel', icon: 'truck', target: { type: 'weekly', amount: 25_000, weekday: 3 } });
  });

  test('its group is gone, or has a new category with its name: refused, and nothing changes', async () => {
    const w = await used(place);
    const trips = await w.s.createGroup('Trips');
    await w.s.updateCategory(w.fuel, { groupId: trips.id });
    const done = await w.s.deleteCategory(w.fuel, w.rent);
    const twin = await w.s.createCategory({ groupId: trips.id, name: 'fuel' });
    await expect(w.s.undoCategoryDeletion(done)).rejects.toThrow("Trips has a new category named fuel, so this isn't undone.");
    await w.inner.softDelete('categories', twin.id);
    await w.s.deleteGroup(trips.id);
    const after = await w.figures();
    const undo = w.s.undoCategoryDeletion(done);
    await expect(undo).rejects.toThrow("Its group Trips was deleted meanwhile, so this isn't undone.");
    await expect(undo).rejects.toBeInstanceOf(UndoRefused);
    expect(await w.figures()).toEqual(after);
  });

  test('a group: deleted, and back as it was', async () => {
    const w = await used(place);
    const trips = await w.s.createGroup('Trips');
    await w.s.updateGroup(trips.id, { hidden: true });
    const before = await w.figures();
    const done = await w.s.deleteGroup(trips.id);
    expect(await w.inner.get<CategoryGroup>('category_groups', trips.id)).toBeNull();
    for (const _ of [1, 2]) {
      await w.s.undoGroupDeletion(done);
      expect(await w.figures()).toEqual(before);
    }
  });
});

test('every category of a full budget', async () => {
  const b = await fullBudget();
  const cats = (await b.repo.list<Category>('categories')).filter((c) => !c.systemKey);
  const content = async () => {
    const rows = await contentOf((t) => b.repo.list(t));
    return { ...rows, assignments: rows.assignments.filter((a) => a.amountIqd !== 0) };
  };
  const before = await content();
  for (const c of cats) {
    const to = cats.find((x) => x.id !== c.id)!;
    const done = await b.services.deleteCategory(c.id, to.id);
    expect(await content()).not.toEqual(before);
    await b.services.undoCategoryDeletion(done);
    expect(await content()).toEqual(before);
  }
});

test('on the phone a write that fails anywhere leaves all as it was, both ways', async () => {
  const w = await used('phone');
  const sqlite = w.db!.$client;
  const breaking = async (tables: string[], run: () => Promise<unknown>) => {
    const before = await w.all();
    for (const table of tables) {
      sqlite.exec(`create trigger broken before update on ${table} begin select raise(abort, 'disk'); end`);
      await expect(run()).rejects.toThrow();
      sqlite.exec('drop trigger broken');
      expect(await w.all()).toEqual(before);
    }
  };
  const tables = ['transactions', 'subtransactions', 'assignments', 'payees', 'scheduled_transactions', 'categories'];
  const before = await w.figures();
  await breaking(tables, () => w.s.deleteCategory(w.fuel, w.rent));
  const done = await w.s.deleteCategory(w.fuel, w.rent);
  await breaking(tables, () => w.s.undoCategoryDeletion(done));
  await w.s.undoCategoryDeletion(done);
  expect(await w.figures()).toEqual(before);
});

describe('with the server', () => {
  let server: PgServer;
  beforeAll(async () => void (server = await pgServer()), 60_000);
  beforeEach(() => server.restart(), 20_000);
  afterAll(() => server.close());

  test('deleted, synced and brought back: the other device has it as before, assignments in their old rows', async () => {
    const mine = await phone(server, BUDGET);
    const s = mine.services;
    await s.seedBudget('Home', ['Groceries', 'Fuel']);
    const cats = await mine.repo.list<Category>('categories');
    const [groceries, fuel] = ['Groceries', 'Fuel'].map((n) => cats.find((c) => c.name === n)!.id);
    const cash = await s.createAccount({ name: 'Cash', type: 'cash', currency: 'IQD', startingBalance: 0 });
    await s.assign(fuel, M, 100);
    await s.assign(groceries, M, 10);
    await s.addTransaction({ accountId: cash.id, date: D, amount: -7, payeeName: 'Station', categoryId: fuel });
    await s.addTransaction({ accountId: cash.id, date: D, amount: -9, splits: [{ categoryId: fuel, amount: -4 }, { categoryId: groceries, amount: -5 }] });
    await s.createSchedule({ accountId: cash.id, categoryId: fuel, amount: -15, rule: { freq: 'month', every: 1 }, startDate: '2027-01-05', remind: false }, D);
    const other = await phone(server, BUDGET);
    const same = async () => {
      await mine.sync();
      await other.sync();
      const content = await contentOf((t) => mine.repo.list(t));
      expect(await contentOf((t) => other.repo.list(t))).toEqual(content);
      expect(await contentOf((t) => server.rows(t))).toEqual(content);
      expect(server.net.refused).toEqual([]);
      return content;
    };
    const before = await same();
    const ids = async () => (await mine.repo.list<Assignment>('assignments')).map((a) => a.id).sort();
    const rowsBefore = await ids();
    const done = await s.deleteCategory(fuel, groceries);
    const gone = await same();
    for (const t of ['transactions', 'subtransactions', 'payees', 'scheduled_transactions', 'assignments', 'categories']) expect(JSON.stringify(gone[t])).not.toContain(fuel);
    await s.undoCategoryDeletion(done);
    expect(await same()).toEqual(before);
    expect(await ids()).toEqual(rowsBefore);
  }, 60_000);
});
