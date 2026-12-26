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
const mend = (cut: NonNullable<World['cut']>) => Object.assign(cut, { at: Infinity, isWritten: false, goesDown: false, isDown: false, meanwhile: null, before: null, refusal: null, n: 0 });
const patch = async (w: World, id: string, over: Partial<Transaction>) => w.inner.upsert<Transaction>('transactions', { ...editable((await w.inner.get<Transaction>('transactions', id))!), ...over });

describe.each(PLACES)('%s', (place) => {
  test.each(['deleteCategory', 'mergeCategories'] as const)('%s moves everything, and Undo brings all of it back exactly', async (action) => {
    const w = await used(place);
    const before = await w.figures();
    const done = await w.s[action](w.fuel, w.rent);
    expect(done.failed).toBeNull();
    const now = await w.figures();
    // Only the favourite still names it.
    for (const [table, rows] of Object.entries(now.rows)) if (table !== 'budget_settings') expect(JSON.stringify(rows)).not.toContain(w.fuel);
    expect(now.rows.assignments.map((a) => [a.categoryId, a.month, a.amountIqd]).sort()).toEqual([[w.rent, '2026-10', 1_000], [w.rent, M, 49_000], [w.rent, '2027-01', -500]].sort());
    expect(await w.s.undoCategoryDeletion(done.undo)).toEqual({ changed: 0 });
    expect(await w.figures()).toEqual(before);
    expect(await w.s.undoCategoryDeletion(done.undo)).toEqual({ changed: 0 });
    expect(await w.figures()).toEqual(before);
  });

  test('an empty category', async () => {
    const w = await used(place);
    const before = await w.figures();
    const done = await w.s.deleteCategory(w.cat('Groceries'), w.rent);
    await w.s.undoCategoryDeletion(done.undo);
    expect(await w.figures()).toEqual(before);
  });

  test('an assigned amount was changed since: nothing at all is undone, and it says which', async () => {
    const w = await used(place);
    const done = await w.s.deleteCategory(w.fuel, w.rent);
    await w.s.assign(w.rent, '2026-10', 3);
    const after = await w.figures();
    const undo = w.s.undoCategoryDeletion(done.undo);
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
    expect(await w.s.undoCategoryDeletion(done.undo)).toEqual({ changed: 1 });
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
    await expect(w.s.undoCategoryDeletion(done.undo)).rejects.toThrow("Trips has a new category named fuel, so this isn't undone.");
    await w.inner.softDelete('categories', twin.id);
    await w.s.deleteGroup(trips.id);
    const after = await w.figures();
    const undo = w.s.undoCategoryDeletion(done.undo);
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
    expect(done.isUnsure).toBe(false);
    expect(await w.inner.get<CategoryGroup>('category_groups', trips.id)).toBeNull();
    for (const _ of [1, 2]) {
      await w.s.undoGroupDeletion(done.undo);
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
    await b.services.undoCategoryDeletion(done.undo);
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
  await breaking(tables, () => w.s.undoCategoryDeletion(done.undo));
  await w.s.undoCategoryDeletion(done.undo);
  expect(await w.figures()).toEqual(before);
});

describe('on the web, where any request can be the last', () => {
  const WRITES = 6;
  const total = async (w: World) => (await w.inner.list<Assignment>('assignments')).reduce((n, a) => n + a.amountIqd, 0);
  const cuts = Array.from({ length: WRITES }, (_, i) => i + 1).flatMap((at) =>
    ([[false, false], [true, false], [false, true], [true, true]] as const).map(([isWritten, goesDown]) => ({ at, isWritten, goesDown })),
  );

  test('one write for each kind of thing', async () => {
    const w = await used('web');
    w.cut!.n = 0;
    await w.s.deleteCategory(w.fuel, w.rent);
    expect(w.cut!.n).toBe(WRITES);
  });

  test.each(cuts)('cut at write $at (written: $isWritten, then gone: $goesDown): no assigned money is lost, and Undo then, after trying again, brings all back', async (how) => {
    for (const next of ['undo', 'again'] as const) {
      const w = await used('web');
      const before = await w.figures();
      const assigned = await total(w);
      Object.assign(w.cut!, { ...how, n: 0 });
      let done = await w.s.deleteCategory(w.fuel, w.rent).catch((e) => {
        expect(e.message).toBe('no answer');
        return null;
      });
      mend(w.cut!);
      expect(await total(w)).toBe(assigned);
      if (!done) {
        // Only when nothing at all was done.
        expect([how.at, how.isWritten, how.goesDown]).toEqual([1, false, false]);
        expect(await w.figures()).toEqual(before);
        break;
      }
      if (how.isWritten && !how.goesDown) expect(done.failed).toBeNull();
      else expect(done.failed).toBe(how.goesDown && how.at === WRITES ? 'unsure' : 'partly');
      if (next !== 'undo') {
        if (!done.failed) continue;
        done = await w.s.deleteCategory(w.fuel, w.rent, done);
        expect(done.failed).toBeNull();
        expect(await total(w)).toBe(assigned);
        const ref = await used('web');
        await ref.s.deleteCategory(ref.fuel, ref.rent);
        const view = async (x: World) => (await x.figures()).budget.rows;
        const [mine, clean] = [await view(w), await view(ref)];
        for (const name of ['Groceries', 'Rent']) expect(mine[w.cat(name)]).toEqual(clean[ref.cat(name)]);
      }
      expect(await w.s.undoCategoryDeletion(done.undo)).toEqual({ changed: 0 });
      expect(await w.figures()).toEqual(before);
    }
  });

  test.each(cuts)('an undo cut at write $at (written: $isWritten, then gone: $goesDown): no assigned money is lost, and it works the second time', async (how) => {
    const w = await used('web');
    const before = await w.figures();
    const assigned = await total(w);
    const done = await w.s.deleteCategory(w.fuel, w.rent);
    Object.assign(w.cut!, { ...how, n: 0 });
    await w.s.undoCategoryDeletion(done.undo).catch((e) => expect(e).not.toBeInstanceOf(UndoRefused));
    mend(w.cut!);
    expect(await total(w)).toBe(assigned);
    // Nothing points at a category that isn't there.
    const live = new Set((await w.inner.list<Category>('categories')).map((c) => c.id));
    for (const t of await w.inner.list<Transaction>('transactions')) if (t.categoryId) expect(live.has(t.categoryId)).toBe(true);
    for (const a of await w.inner.list<Assignment>('assignments')) if (a.amountIqd) expect(live.has(a.categoryId)).toBe(true);
    expect(await w.s.undoCategoryDeletion(done.undo)).toEqual({ changed: 0 });
    expect(await w.figures()).toEqual(before);
  });

  test('the money of an undo is back, but not its payments: a later change of the amounts is no obstacle', async () => {
    const w = await used('web');
    const done = await w.s.deleteCategory(w.fuel, w.rent);
    Object.assign(w.cut!, { at: 3, n: 0 });
    await expect(w.s.undoCategoryDeletion(done.undo)).rejects.toThrow('no answer');
    mend(w.cut!);
    await w.s.assign(w.fuel, M, 1);
    expect(await w.s.undoCategoryDeletion(done.undo)).toEqual({ changed: 0 });
    expect(await w.category(w.plain.id)).toBe(w.fuel);
    expect((await w.inner.list<Assignment>('assignments', { categoryId: w.fuel, month: M }))[0].amountIqd).toBe(1);
  });

  test('the money of an undo is back, and the category was deleted again since: refused', async () => {
    const w = await used('web');
    const first = await w.s.deleteCategory(w.fuel, w.rent);
    Object.assign(w.cut!, { at: 3, n: 0 });
    await expect(w.s.undoCategoryDeletion(first.undo)).rejects.toThrow('no answer');
    mend(w.cut!);
    await w.s.deleteCategory(w.fuel, w.cat('Groceries'));
    const after = await w.figures();
    await expect(w.s.undoCategoryDeletion(first.undo)).rejects.toThrow('Category Fuel was deleted again.');
    expect(await w.figures()).toEqual(after);
  });

  test('450 payments are three requests, and another device\'s new amount is never written over', async () => {
    const w = await used('web');
    const rows = await w.inner.upsertMany<Transaction>('transactions', Array.from({ length: 450 }, (_, i) => ({ accountId: w.cash.id, date: D, amount: -1 - i, amountIqd: -1 - i, categoryId: w.fuel }) as Transaction));
    w.cut!.n = 0;
    w.cut!.meanwhile = async (n) => n === 1 && patch(w, rows[449].id, { amount: -9_999, amountIqd: -9_999 });
    const done = await w.s.deleteCategory(w.fuel, w.rent);
    expect(w.cut!.n).toBe(WRITES + 2);
    w.cut!.meanwhile = null;
    expect(await w.s.undoCategoryDeletion(done.undo)).toEqual({ changed: 0 });
    expect(await w.inner.get<Transaction>('transactions', rows[449].id)).toMatchObject({ amount: -9_999, categoryId: w.fuel });
  });

  test('another device assigns to it while it is being deleted: that money goes along too, and comes back', async () => {
    for (let at = 1; at <= WRITES; at++) {
      const w = await used('web');
      const assigned = await total(w);
      w.cut!.n = 0;
      w.cut!.meanwhile = async (n) => n === at && w.inner.upsert<Assignment>('assignments', { categoryId: w.fuel, month: '2026-10', amountIqd: (await w.inner.list<Assignment>('assignments', { categoryId: w.fuel, month: '2026-10' }))[0].amountIqd + 5_000 });
      const done = await w.s.deleteCategory(w.fuel, w.rent);
      w.cut!.meanwhile = null;
      expect(done.failed).toBeNull();
      const live = new Set((await w.inner.list<Category>('categories')).map((c) => c.id));
      const seen = (await w.inner.list<Assignment>('assignments')).filter((a) => live.has(a.categoryId)).reduce((n, a) => n + a.amountIqd, 0);
      if (at === WRITES) continue; // the category was gone before: the money is ready to assign
      expect([at, seen]).toEqual([at, assigned + 5_000]);
      await w.s.undoCategoryDeletion(done.undo);
      expect([at, await total(w)]).toEqual([at, assigned + 5_000]);
      expect((await w.figures()).budget.rows[w.rent].assigned).toBe(9_000);
      expect((await w.inner.list<Assignment>('assignments', { categoryId: w.fuel, month: '2026-10' }))[0].amountIqd).toBe(6_000);
    }
  });

  test('another device is faster at one of the amounts: no money is lost, and none stays behind', async () => {
    for (const who of ['fuel', 'rent'] as const) {
      const w = await used('web');
      w.cut!.n = 0;
      let isDone = false;
      w.cut!.before = async (n) => {
        if (n !== 3 || isDone) return;
        isDone = true;
        await w.inner.upsert<Assignment>('assignments', { categoryId: w[who], month: M, amountIqd: 70_000 });
      };
      const done = await w.s.deleteCategory(w.fuel, w.rent);
      expect(done.failed).toBeNull();
      const rows = (await w.figures()).budget.rows;
      expect(rows[w.rent].assigned).toBe(who === 'fuel' ? 79_000 : 110_000);
      await w.s.undoCategoryDeletion(done.undo);
      const back = (await w.figures()).budget.rows;
      expect([back[w.fuel].assigned, back[w.rent].assigned]).toEqual(who === 'fuel' ? [70_000, 9_000] : [40_000, 70_000]);
    }
  });

  test('stopped, then another replacement, and then the first one again: Undo still brings all of it back', async () => {
    for (let first = 1; first <= WRITES; first++)
      for (let second = 1; second <= WRITES + 4; second++) {
        const w = await used('web');
        const before = await w.figures();
        const assigned = await total(w);
        const go = async (to: string, earlier: Awaited<ReturnType<typeof w.s.deleteCategory>> | null, at: number) => {
          Object.assign(w.cut!, { at, n: 0 });
          const done = await w.s.deleteCategory(w.fuel, to, earlier).catch(() => earlier);
          mend(w.cut!);
          expect(await total(w)).toBe(assigned);
          return done;
        };
        let done = await go(w.rent, null, first);
        done = await go(w.cat('Groceries'), done, second);
        done = await go(w.rent, done, Infinity);
        if (done) await w.s.undoCategoryDeletion(done.undo);
        expect([first, second, await w.figures()]).toEqual([first, second, before]);
      }
  });

  test('parts that were replaced since are counted as a payment that was changed', async () => {
    const w = await used('web');
    const done = await w.s.deleteCategory(w.fuel, w.rent);
    await w.s.replaceSplits(w.split.id, { amount: -300, splits: [{ categoryId: w.rent, amount: -150 }, { categoryId: w.cat('Groceries'), amount: -150 }] });
    expect(await w.s.undoCategoryDeletion(done.undo)).toEqual({ changed: 1 });
  });

  test('an undo that is refused half way, for an amount was changed at that moment, changes nothing', async () => {
    const w = await used('web');
    const done = await w.s.deleteCategory(w.fuel, w.rent);
    w.cut!.n = 0;
    w.cut!.meanwhile = async (n) => n === 1 && w.inner.upsert<Assignment>('assignments', { categoryId: w.rent, month: M, amountIqd: 3 });
    await expect(w.s.undoCategoryDeletion(done.undo)).rejects.toThrow("The amount for Rent was changed meanwhile, so this isn't undone.");
    w.cut!.meanwhile = null;
    expect(await w.inner.get('categories', w.fuel)).toBeNull();
    expect(await w.category(w.plain.id)).toBe(w.rent);
  });

  test('refused by the server, while another device has just moved one of the payments itself: that is no success', async () => {
    const w = await used('web');
    Object.assign(w.cut!, { at: 1, n: 0, refusal: { message: 'permission denied', code: '42501', status: 403 }, before: () => patch(w, w.plain.id, { categoryId: w.rent }) });
    await expect(w.s.deleteCategory(w.fuel, w.rent)).rejects.toThrow('permission denied');
    expect(await w.inner.get('categories', w.fuel)).not.toBeNull();
  });

  test('a group whose deletion got no answer', async () => {
    for (const isWritten of [true, false]) {
      const w = await used('web');
      const trips = await w.s.createGroup('Trips');
      const before = await w.figures();
      Object.assign(w.cut!, { at: 1, n: 0, isWritten, goesDown: true });
      const done = await w.s.deleteGroup(trips.id);
      mend(w.cut!);
      expect(done.isUnsure).toBe(true);
      await w.s.undoGroupDeletion(done.undo);
      expect(await w.figures()).toEqual(before);
    }
  });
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
    await s.undoCategoryDeletion(done.undo);
    expect(await same()).toEqual(before);
    expect(await ids()).toEqual(rowsBefore);
  }, 60_000);
});
