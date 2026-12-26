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
const mend = (cut: NonNullable<World['cut']>) => Object.assign(cut, { at: Infinity, isWritten: false, goesDown: false, isDown: false, meanwhile: null, before: null, refusal: null, n: 0 });

describe.each(PLACES)('%s', (place) => {
  test.each(Object.entries(ACTIONS))('%s, and Undo: every figure is as before', async (_name, act) => {
    const w = await planned(place);
    const before = await w.figures();
    const done = await act(w);
    expect(done!.failed).toBeNull();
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
    expect(done!.failed).toBeNull();
    Object.assign(w.cut!, { at: 1, n: 0, isWritten: false });
    await expect(w.s.undoAssigned(done!.undo)).rejects.toThrow('no answer');
    Object.assign(w.cut!, { at: 1, n: 0, isWritten: true });
    await w.s.undoAssigned(done!.undo);
    expect(await w.figures()).toEqual(before);
  });

  describe.each([true, false])('the connection goes with the answer (written: %s)', (isWritten) => {
    const cutOff = async (w: World, act: (w: World) => ReturnType<typeof ACTIONS.move>) => {
      Object.assign(w.cut!, { at: 1, n: 0, isWritten, goesDown: true });
      const done = await act(w);
      mend(w.cut!);
      expect(done!.failed).toBe('unsure');
      return done!;
    };

    test.each(Object.entries(ACTIONS))('%s: it is not known; Undo finds out', async (_name, act) => {
      const w = await planned('web');
      const start = await w.figures();
      const done = await cutOff(w, act);
      expect(isWritten).toBe(JSON.stringify(await w.figures()) !== JSON.stringify(start));
      await w.s.undoAssigned(done.undo);
      expect(await w.figures()).toEqual(start);
    });

    test('done anew by an owner who still sees the old amounts: never twice', async () => {
      for (const again of ['move', 'auto'] as const) {
        const w = await planned('web');
        const now = () => Promise.all(['Groceries', 'Fuel', 'Rent'].map(async (n) => (await w.amount(n))[0] ?? 0));
        const start = await now();
        const seen = (id: string) => start[['Groceries', 'Fuel', 'Rent'].findIndex((n) => w.cat(n) === id)];
        await cutOff(w, ACTIONS[again]);
        const once = await now();
        const anew = again === 'move' ? w.s.moveMoney(w.cat('Groceries'), w.cat('Rent'), M, 20_000, seen) : w.s.assignMany(M, { [w.cat('Groceries')]: 1, [w.cat('Fuel')]: 20_000, [w.cat('Rent')]: 300_000 }, seen);
        if (isWritten) await expect(anew).rejects.toThrow('The amounts were changed meanwhile. Please look again.');
        else await anew;
        const ref = await planned('web');
        await ACTIONS[again](ref);
        expect(await now()).toEqual(await Promise.all(['Groceries', 'Fuel', 'Rent'].map(async (n) => (await ref.amount(n))[0] ?? 0)));
        if (isWritten) expect(await now()).toEqual(once);
      }
    });
  });

  test('an undo of what never arrived does nothing, also when another device wrote the same amount', async () => {
    const w = await planned('web');
    Object.assign(w.cut!, { at: 1, n: 0, isWritten: false, goesDown: true });
    const done = await ACTIONS['assign to one that had nothing'](w);
    mend(w.cut!);
    await w.inner.upsert<Assignment>('assignments', { categoryId: w.cat('Fuel'), month: '2027-01', amountIqd: 50_000 });
    const after = await w.figures();
    await w.s.undoAssigned(done!.undo);
    expect(await w.figures()).toEqual(after);
  });
});

describe('on the web, with another device at the same moment', () => {
  const REFUSALS = [{ code: '42501', status: 403, message: 'permission denied' }, { code: '57014', status: 500, message: 'canceling statement' }, { status: 401, message: 'JWT expired' }];

  test.each(REFUSALS)('refused by the server ($message): thrown, also when the amounts are there already for another reason', async (refusal) => {
    const w = await planned('web');
    // Another device has just given Rent what this move would.
    Object.assign(w.cut!, { at: 1, n: 0, refusal, before: () => w.inner.upsert<Assignment>('assignments', { categoryId: w.cat('Rent'), month: M, amountIqd: 20_000 }) });
    await expect(ACTIONS.move(w)).rejects.toThrow(refusal.message);
    expect([await w.amount('Groceries'), await w.amount('Rent')]).toEqual([[200_000], [20_000]]);
  });

  test('a lost answer, and one amount that is there for another reason: nobody says that it is done', async () => {
    const w = await planned('web');
    Object.assign(w.cut!, { at: 1, n: 0, before: () => w.inner.upsert<Assignment>('assignments', { categoryId: w.cat('Rent'), month: M, amountIqd: 20_000 }) });
    const done = await ACTIONS.move(w).catch((e: Error) => e.message);
    expect(done === 'no answer' || (done as { failed: unknown }).failed === 'unsure').toBe(true);
    expect([await w.amount('Groceries'), await w.amount('Rent')]).toEqual([[200_000], [20_000]]);
  });

  test('it creates the same row first (23505): read again, and done once', async () => {
    const w = await planned('web');
    w.cut!.n = 0;
    w.cut!.before = async (n) => n === 1 && w.inner.upsert<Assignment>('assignments', { categoryId: w.cat('Fuel'), month: M, amountIqd: 300 });
    const done = await ACTIONS.cover(w);
    expect([await w.amount('Groceries'), await w.amount('Fuel')]).toEqual([[190_000], [10_300]]);
    await w.s.undoAssigned(done!.undo);
    expect([await w.amount('Groceries'), await w.amount('Fuel')]).toEqual([[200_000], [300]]);
  });

  test.each(['Groceries', 'Fuel'])('its newer amount for %s stays: the move is still made on both sides, and its Undo gives back what that device wrote', async (name) => {
    const w = await planned('web');
    await w.s.assign(w.cat('Fuel'), M, 500);
    w.cut!.n = 0;
    w.cut!.before = async (n) => n === 1 && w.inner.upsert<Assignment>('assignments', { categoryId: w.cat(name), month: M, amountIqd: 70_000 });
    const done = await ACTIONS.cover(w);
    const was = name === 'Fuel' ? [200_000, 70_000] : [70_000, 500];
    expect([(await w.amount('Groceries'))[0], (await w.amount('Fuel'))[0]]).toEqual([was[0] - 10_000, was[1] + 10_000]);
    await w.s.undoAssigned(done!.undo);
    expect([(await w.amount('Groceries'))[0], (await w.amount('Fuel'))[0]]).toEqual(was);
  });

  test.each(['Groceries', 'Fuel'])('it is faster every time, at %s: nothing is done on one side only, and it is said', async (name) => {
    const w = await planned('web');
    await w.s.assign(w.cat('Fuel'), M, 500);
    let k = 0;
    w.cut!.before = async () => w.inner.upsert<Assignment>('assignments', { categoryId: w.cat(name), month: M, amountIqd: 70_000 + ++k });
    await expect(ACTIONS.cover(w)).rejects.toThrow('changed');
    const [g, f] = [(await w.amount('Groceries'))[0], (await w.amount('Fuel'))[0]];
    expect([g, f]).toEqual(name === 'Fuel' ? [200_000, 70_000 + k] : [70_000 + k, 500]);
  });

  test.each(['Groceries', 'Rent'])('during an Undo it changes %s: that is refused, and nothing stands on one side only', async (name) => {
    const w = await planned('web');
    const done = await ACTIONS.move(w);
    w.cut!.n = 0;
    w.cut!.before = async (n) => n === 1 && w.inner.upsert<Assignment>('assignments', { categoryId: w.cat(name), month: M, amountIqd: 77 });
    const undo = w.s.undoAssigned(done!.undo);
    await expect(undo).rejects.toThrow(`The amount for ${name} was changed meanwhile, so this isn't undone.`);
    await expect(undo).rejects.toBeInstanceOf(UndoRefused);
    expect([(await w.amount('Groceries'))[0], (await w.amount('Rent'))[0]]).toEqual(name === 'Rent' ? [180_000, 77] : [77, 20_000]);
  });

  test('during an Undo whose answer is lost with the connection, it changes one amount: trying again leaves nothing on one side only', async () => {
    const w = await planned('web');
    const done = await ACTIONS.move(w);
    Object.assign(w.cut!, { at: 1, n: 0, isWritten: true, goesDown: true, before: (n: number) => (n === 1 ? w.inner.upsert<Assignment>('assignments', { categoryId: w.cat('Rent'), month: M, amountIqd: 77 }) : Promise.resolve()) });
    await expect(w.s.undoAssigned(done!.undo)).rejects.not.toBeInstanceOf(UndoRefused);
    mend(w.cut!);
    await expect(w.s.undoAssigned(done!.undo)).rejects.toThrow("The amount for Rent was changed meanwhile, so this isn't undone.");
    expect([(await w.amount('Groceries'))[0], (await w.amount('Rent'))[0]]).toEqual([180_000, 77]);
  });

  test('the putting back fails too: the action says that it is only partly done, and Undo takes back the part', async () => {
    const w = await planned('web');
    const before = 200_000;
    Object.assign(w.cut!, { at: 2, n: 0, before: (n: number) => (n === 1 ? w.inner.upsert<Assignment>('assignments', { categoryId: w.cat('Rent'), month: M, amountIqd: 77 }) : Promise.resolve()) });
    await w.s.assign(w.cat('Fuel'), M, 0);
    w.cut!.n = 0;
    await w.inner.upsert<Assignment>('assignments', { categoryId: w.cat('Rent'), month: M, amountIqd: 1 });
    const done = await ACTIONS.move(w);
    expect(done).toMatchObject({ failed: 'partly' });
    mend(w.cut!);
    await w.s.undoAssigned(done!.undo);
    expect([(await w.amount('Groceries'))[0], (await w.amount('Rent'))[0]]).toEqual([before, 77]);
  });
});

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
