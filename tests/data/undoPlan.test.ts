/**
 * @jest-environment node
 */
// Undo of what is done on the Plan: money assigned, moved and assigned by itself.
import { UndoRefused } from '../../src/data/deletion';
import type { Assignment, Category } from '../../src/domain/types';
import { BUDGET } from '../support/fullBudget';
import { contentOf, type PgServer, pgServer, phone } from '../support/pgServer';
import { D, PLACES, type Place, world } from '../support/world';

const M = '2026-12';
type World = Awaited<ReturnType<typeof world>>;

/** Groceries 200,000 of which 30,000 are spent, Fuel overspent by 10,000 with nothing assigned, Rent 5 last month. */
async function planned(place: Place) {
  const w = await world(place);
  const { s, cat, cash } = w;
  await s.assign(cat('Groceries'), M, 200_000);
  await s.assign(cat('Rent'), '2026-11', 5);
  await s.addTransaction({ accountId: cash.id, date: D, amount: -30_000, categoryId: cat('Groceries') });
  await s.addTransaction({ accountId: cash.id, date: D, amount: -10_000, categoryId: cat('Fuel') });
  const amount = async (name: string, month = M) =>
    (await w.inner.list<Assignment>('assignments', { categoryId: cat(name), month })).map((a) => a.amountIqd);
  /** Everything, but a row that assigns nothing is as good as none. */
  const figures = async () => {
    const { rows, ...rest } = await w.all();
    return { ...rest, rows: { ...rows, assignments: rows.assignments.filter((a) => a.amountIqd !== 0) } };
  };
  return { ...w, amount, figures };
}
const ACTIONS = {
  assign: (w: World) => w.s.assign(w.cat('Groceries'), M, 50_000),
  'assign to one that had nothing': (w: World) => w.s.assign(w.cat('Fuel'), M, 50_000),
  'take all back': (w: World) => w.s.assign(w.cat('Groceries'), M, 0),
  move: (w: World) => w.s.moveMoney(w.cat('Groceries'), w.cat('Rent'), M, 20_000),
  cover: (w: World) => w.s.moveMoney(w.cat('Groceries'), w.cat('Fuel'), M, 10_000),
  auto: (w: World) => w.s.assignMany(M, { [w.cat('Groceries')]: 1, [w.cat('Fuel')]: 20_000, [w.cat('Rent')]: 300_000 }),
};
const sum = (rows: { amountIqd: number }[]) => rows.reduce((n, a) => n + a.amountIqd, 0);
const mend = (cut: NonNullable<World['cut']>) => Object.assign(cut, { at: Infinity, isWritten: false, goesDown: false, isDown: false, meanwhile: null, n: 0 });

describe.each(PLACES)('%s', (place) => {
  test.each(Object.entries(ACTIONS))('%s, and Undo: every figure is as before', async (_name, act) => {
    const w = await planned(place);
    const before = await w.figures();
    const done = await act(w);
    expect(done!.isUnsure).toBe(false);
    expect(await w.figures()).not.toEqual(before);
    await w.s.undoAssigned(done!.undo);
    expect(await w.figures()).toEqual(before);
    await w.s.undoAssigned(done!.undo); // again changes nothing
    expect(await w.figures()).toEqual(before);
  });

  test('when nothing changes nothing is written, and there is nothing to undo', async () => {
    const w = await planned(place);
    const rows = await w.inner.list<Assignment>('assignments');
    expect(await w.s.assign(w.cat('Groceries'), M, 200_000)).toBeNull();
    expect(await w.s.assign(w.cat('Fuel'), M, 0)).toBeNull();
    expect(await w.s.assignMany(M, {})).toBeNull();
    expect(await w.s.assignMany(M, { [w.cat('Fuel')]: 0 })).toBeNull();
    expect(await w.s.moveMoney(w.cat('Groceries'), w.cat('Fuel'), M, 0)).toBeNull();
    expect(await w.inner.list<Assignment>('assignments')).toEqual(rows);
  });

  test('one of the amounts was changed since: nothing of the action is undone, and it says which', async () => {
    for (const changed of ['Groceries', 'Rent'] as const)
      for (const amount of [77, 180_000, 0]) {
        const w = await planned(place);
        const done = await ACTIONS.move(w);
        expect([await w.amount('Groceries'), await w.amount('Rent')]).toEqual([[180_000], [20_000]]);
        if ((await w.amount(changed))[0] === amount) continue;
        await w.s.assign(w.cat(changed), M, amount);
        const after = await w.figures();
        const undo = w.s.undoAssigned(done!.undo);
        await expect(undo).rejects.toThrow(`The amount for ${changed} was changed meanwhile, so this isn't undone.`);
        await expect(undo).rejects.toBeInstanceOf(UndoRefused);
        expect(await w.figures()).toEqual(after);
      }
  });

  test('changed since to what it was before the action, on one side of a move only: that is no undo of it', async () => {
    const w = await planned(place);
    const done = await ACTIONS.move(w);
    await w.s.assign(w.cat('Groceries'), M, 200_000);
    const after = await w.figures();
    await expect(w.s.undoAssigned(done!.undo)).rejects.toThrow('The amount for Groceries was changed meanwhile');
    expect(await w.figures()).toEqual(after);
  });

  test('other months and other categories that changed since stay as they are', async () => {
    const w = await planned(place);
    const done = await ACTIONS.assign(w);
    await w.s.assign(w.cat('Groceries'), '2027-01', 9);
    await w.s.assign(w.cat('Fuel'), M, 8);
    await w.s.undoAssigned(done!.undo);
    expect([await w.amount('Groceries'), await w.amount('Groceries', '2027-01'), await w.amount('Fuel')]).toEqual([[200_000], [9], [8]]);
  });

  test('no money goes back to a category that is gone by now', async () => {
    const w = await planned(place);
    // All of Rent went to Fuel, so that deleting Rent changes no amount.
    const done = await w.s.moveMoney(w.cat('Rent'), w.cat('Fuel'), '2026-11', 5);
    await w.inner.softDelete('categories', w.cat('Rent'));
    const after = await w.figures();
    const undo = w.s.undoAssigned(done!.undo);
    await expect(undo).rejects.toThrow("Rent was deleted meanwhile, so this isn't undone.");
    await expect(undo).rejects.toBeInstanceOf(UndoRefused);
    expect(await w.figures()).toEqual(after);
  });
});

test('on the phone a move or its undo that fails half way leaves all as it was', async () => {
  const w = await planned('phone');
  await w.s.assign(w.cat('Rent'), M, 1);
  const rent = w.cat('Rent');
  const sqlite = w.db!.$client;
  const breaking = async (run: () => Promise<unknown>) => {
    const before = await w.all();
    // The second of the two rows.
    sqlite.exec(`create trigger broken before update on assignments when new.category_id = '${rent}' begin select raise(abort, 'disk'); end`);
    await expect(run()).rejects.toThrow();
    sqlite.exec('drop trigger broken');
    expect(await w.all()).toEqual(before);
  };
  await breaking(() => ACTIONS.move(w));
  const done = await ACTIONS.move(w);
  await breaking(() => w.s.undoAssigned(done!.undo));
  await w.s.undoAssigned(done!.undo);
  expect([await w.amount('Groceries'), await w.amount('Rent')]).toEqual([[200_000], [1]]);
});

describe('on the web, where any request can be the last', () => {
  test.each(Object.entries(ACTIONS))('%s is one write, and so is its undo', async (_name, act) => {
    const w = await planned('web');
    w.cut!.n = 0;
    const done = await act(w);
    expect(w.cut!.n).toBe(1);
    await w.s.undoAssigned(done!.undo);
    expect(w.cut!.n).toBe(2);
  });

  test.each(Object.entries(ACTIONS))('%s: a write that did not arrive throws and changes nothing; a lost answer is asked for', async (_name, act) => {
    const w = await planned('web');
    const before = await w.figures();
    Object.assign(w.cut!, { at: 1, n: 0 });
    await expect(act(w)).rejects.toThrow('no answer');
    expect(await w.figures()).toEqual(before);
    Object.assign(w.cut!, { at: 1, n: 0, isWritten: true });
    const done = await act(w);
    expect(done!.isUnsure).toBe(false);
    Object.assign(w.cut!, { at: 1, n: 0, isWritten: false });
    await expect(w.s.undoAssigned(done!.undo)).rejects.toThrow('no answer');
    Object.assign(w.cut!, { at: 1, n: 0, isWritten: true });
    await w.s.undoAssigned(done!.undo);
    expect(await w.figures()).toEqual(before);
  });

  describe.each([true, false])('the connection goes with the answer (written: %s)', (isWritten) => {
    test.each(Object.entries(ACTIONS))('%s: it is not known; Undo then, or trying again, does it once', async (_name, act) => {
      const once = await planned('web');
      const before = await once.figures();
      await act(once);
      const after = (await once.figures()).budget.rows;
      const names = (w: World, rows: Record<string, unknown>) => ['Groceries', 'Fuel', 'Rent'].map((n) => rows[w.cat(n)]);
      for (const isRetried of [true, false]) {
        const w = await planned('web');
        const start = await w.figures();
        expect(start.budget.readyToAssign).toBe(before.budget.readyToAssign);
        Object.assign(w.cut!, { at: 1, n: 0, isWritten, goesDown: true });
        let done = await act(w);
        mend(w.cut!);
        expect(done!.isUnsure).toBe(true);
        if (isRetried) {
          done = await retry[_name as keyof typeof ACTIONS](w, done!);
          expect(done!.isUnsure).toBe(false);
          expect(names(w, (await w.figures()).budget.rows)).toEqual(names(once, after));
        }
        await w.s.undoAssigned(done!.undo);
        expect(await w.figures()).toEqual(start);
      }
    });

    test('tried again with other categories and amounts: as if only that had been done, and one Undo takes back all', async () => {
      const w = await planned('web');
      const start = await w.figures();
      Object.assign(w.cut!, { at: 1, n: 0, isWritten, goesDown: true });
      const first = await ACTIONS.move(w);
      mend(w.cut!);
      Object.assign(w.cut!, { at: 1, n: 0, isWritten, goesDown: true });
      const second = await w.s.moveMoney(w.cat('Groceries'), w.cat('Fuel'), M, 7_000, first);
      expect(second!.isUnsure).toBe(true);
      mend(w.cut!);
      const third = await w.s.moveMoney(w.cat('Groceries'), w.cat('Fuel'), M, 8_000, second);
      expect(third!.isUnsure).toBe(false);
      expect([await w.amount('Groceries'), await w.amount('Fuel'), sum(await w.inner.list<Assignment>('assignments', { month: M }))]).toEqual([[192_000], [8_000], 200_000]);
      await w.s.undoAssigned(third!.undo);
      expect(await w.figures()).toEqual(start);
    });

    test('never known, twice: Undo finds out which of them arrived', async () => {
      const w = await planned('web');
      const start = await w.figures();
      Object.assign(w.cut!, { at: 1, n: 0, isWritten: true, goesDown: true });
      const first = await ACTIONS.move(w);
      mend(w.cut!);
      Object.assign(w.cut!, { at: 1, n: 0, isWritten, goesDown: true });
      const second = await w.s.moveMoney(w.cat('Groceries'), w.cat('Fuel'), M, 7_000, first);
      mend(w.cut!);
      await w.s.undoAssigned(second!.undo);
      expect(await w.figures()).toEqual(start);
    });
  });

  test('tried again after another device changed one of the amounts: nothing is written on a guess', async () => {
    const w = await planned('web');
    Object.assign(w.cut!, { at: 1, n: 0, isWritten: true, goesDown: true });
    const first = await ACTIONS.move(w);
    mend(w.cut!);
    await w.s.assign(w.cat('Groceries'), M, 3);
    const after = await w.figures();
    await expect(w.s.moveMoney(w.cat('Groceries'), w.cat('Rent'), M, 20_000, first)).rejects.toThrow('changed meanwhile');
    expect(await w.figures()).toEqual(after);
  });
});
const retry: Record<keyof typeof ACTIONS, (w: World, earlier: NonNullable<Awaited<ReturnType<World['s']['assign']>>>) => ReturnType<World['s']['assign']>> = {
  assign: (w, e) => w.s.assign(w.cat('Groceries'), M, 50_000, e),
  'assign to one that had nothing': (w, e) => w.s.assign(w.cat('Fuel'), M, 50_000, e),
  'take all back': (w, e) => w.s.assign(w.cat('Groceries'), M, 0, e),
  move: (w, e) => w.s.moveMoney(w.cat('Groceries'), w.cat('Rent'), M, 20_000, e),
  cover: (w, e) => w.s.moveMoney(w.cat('Groceries'), w.cat('Fuel'), M, 10_000, e),
  auto: (w, e) => w.s.assignMany(M, { [w.cat('Groceries')]: 1, [w.cat('Fuel')]: 20_000, [w.cat('Rent')]: 300_000 }, e),
};

describe('with the server', () => {
  let server: PgServer;
  beforeAll(async () => void (server = await pgServer()), 60_000);
  beforeEach(() => server.restart(), 20_000);
  afterAll(() => server.close());

  test('a move and its undo reach the other device; what that one changed meanwhile ends the undo on both sides', async () => {
    const mine = await phone(server, BUDGET);
    await mine.services.seedBudget('Home', ['Groceries', 'Fuel']);
    const cats = await mine.repo.list<Category>('categories');
    const [groceries, fuel] = ['Groceries', 'Fuel'].map((n) => cats.find((c) => c.name === n)!.id);
    await mine.services.assign(groceries, M, 100);
    const other = await phone(server, BUDGET);
    const same = async () => {
      await mine.sync();
      await other.sync();
      await mine.sync();
      const content = await contentOf((t) => mine.repo.list(t));
      expect(await contentOf((t) => other.repo.list(t))).toEqual(content);
      expect(await contentOf((t) => server.rows(t))).toEqual(content);
      const of = (id: string) => content.assignments.find((a) => a.categoryId === id)?.amountIqd ?? 0;
      return [of(groceries), of(fuel)];
    };
    expect(await same()).toEqual([100, 0]);
    const move = await mine.services.moveMoney(groceries, fuel, M, 40);
    expect(await same()).toEqual([60, 40]);
    await mine.services.undoAssigned(move!.undo);
    expect(await same()).toEqual([100, 0]);
    const again = await mine.services.moveMoney(groceries, fuel, M, 40);
    await same();
    await other.services.assign(fuel, M, 90);
    expect(await same()).toEqual([60, 90]);
    await expect(mine.services.undoAssigned(again!.undo)).rejects.toThrow('The amount for Fuel was changed meanwhile');
    expect(await same()).toEqual([60, 90]);
  }, 60_000);
});
