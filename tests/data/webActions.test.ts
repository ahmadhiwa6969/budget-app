/**
 * @jest-environment node
 */
// What the owner does on the web, on Postgres with the real migrations, when the line or another device gets in between at any request:
// it is done as a whole or not at all, Undo takes back all of it, and what others wrote stays.
import type { CategoryBack } from '../../src/data/categoryDeletion';
import type { Undone } from '../../src/data/deletion';
import { ALL_TABLES } from '../../src/data/repository';
import { createServices, type Services } from '../../src/data/services';
import { editable } from '../../src/data/serviceUtils';
import { createSupabaseRepository } from '../../src/data/supabaseRepository';
import type { Call } from '../../src/data/webTransaction';
import { readBackup } from '../../src/domain/backup';
import type { Assignment, Category, Subtransaction, Transaction } from '../../src/domain/types';
import { undoneText } from '../../src/features/many/words';
import { categoryBackText } from '../../src/features/plan/undoWords';
import { undoable, type Undoable } from '../../src/features/undo/undoOffer';
import { exportJson } from '../../src/platform/export';
import { BUDGET, NOW } from '../support/fullBudget';
import { contentOf, phone } from '../support/pgServer';
import { D, photo, theServer, world } from '../support/world';

const M = '2026-12';
jest.setTimeout(120_000);

/** Some of everything. The category Fuel has all that a category can have. */
async function made() {
  const w = await world('web');
  const { s, r, cat, cash, card, ali } = w;
  const [fuel, rent, food] = [cat('Fuel'), cat('Rent'), cat('Groceries')];
  const plain = await s.addTransaction({ accountId: cash.id, date: D, amount: -7_000, payeeName: 'Station', categoryId: fuel });
  const waiting = await s.addTransaction({ accountId: card.id, date: D, amount: -90, payeeName: 'Station', categoryId: fuel, approved: false });
  const split = await s.addTransaction({ accountId: cash.id, date: D, amount: -300, splits: [{ categoryId: fuel, amount: -100 }, { categoryId: rent, amount: -200 }] });
  await r.addReceipt(photo(1, split.id));
  await r.addReceipt(photo(2, plain.id));
  const [out, back] = await s.addTransfer({ fromAccountId: cash.id, toAccountId: card.id, amount: 5_000, date: D });
  await s.addTransfer({ fromAccountId: cash.id, toAccountId: ali.id, amount: 100, date: D, categoryId: fuel });
  await s.createSchedule({ accountId: cash.id, categoryId: fuel, amount: -15, rule: { freq: 'month', every: 1 }, startDate: '2027-01-05', remind: false }, D);
  await s.assignMany(M, { [fuel]: 40_000, [rent]: 9_000 });
  await s.assign(fuel, '2026-10', 1_000);
  const group = await s.createGroup('Empty');
  /** Everything, but a row that assigns nothing is as good as none. */
  const figures = async () => {
    const { rows, ...rest } = await w.all();
    return { ...rest, rows: { ...rows, assignments: rows.assignments.filter((a) => a.amountIqd !== 0) } };
  };
  /** Nothing is there by half: a backup of it is clean, and splits and transfers are whole. */
  const expectWhole = async () => {
    const { loose } = await readBackup(await exportJson(w.inner, NOW));
    expect(Object.entries(loose).filter(([, n]) => n > 0)).toEqual([]);
    const all = await w.inner.list<Transaction>('transactions');
    const parts = await w.inner.list<Subtransaction>('subtransactions');
    for (const t of all) {
      if (t.kind === 'split') expect(parts.filter((p) => p.transactionId === t.id).reduce((n, p) => n + p.amount, 0)).toBe(t.amount);
      if (t.transferPeerId) expect(all.map((x) => x.id)).toContain(t.transferPeerId);
    }
    expect(parts.every((p) => all.some((t) => t.id === p.transactionId))).toBe(true);
  };
  const amount = async (id: string, month = M) => (await w.inner.list<Assignment>('assignments', { categoryId: id, month }))[0]?.amountIqd ?? 0;
  /** Another device writes this row, also one that is deleted, for it has not heard of that. */
  const patch = async (id: string, over: Partial<Transaction>) =>
    w.inner.upsert<Transaction>('transactions', { ...editable((await w.inner.getIncludingDeleted<Transaction>('transactions', id))!), ...over });
  return { ...w, fuel, rent, food, plain, waiting, split, out, back, group, figures, expectWhole, amount, patch };
}
let base: Awaited<ReturnType<typeof made>> | null = null;
const asOwner = (sql: string) => theServer().pg.exec(`reset role; set session_replication_role = replica; ${sql}; set session_replication_role = origin; set role authenticated`);
/** The same budget each time, on a line of its own. */
async function used() {
  if (base) await asOwner(ALL_TABLES.map((t) => `delete from ${t}; insert into ${t} select * from kept.${t}`).join('; '));
  else {
    base = await made();
    await asOwner(`create schema kept; ${ALL_TABLES.map((t) => `create table kept.${t} as select * from ${t}`).join('; ')}`);
  }
  const { client, net } = theServer().connect();
  const repo = createSupabaseRepository(client, BUDGET);
  return { ...base, repo, net, client, s: createServices(repo, () => 1_500_000), others: createServices(base.inner, () => 1_500_000) as Services };
}
type World = Awaited<ReturnType<typeof used>>;

const words = { done: '', back: '', failed: '' };
const byCategory = (action: 'deleteCategory' | 'mergeCategories') => (w: World) =>
  undoable(() => w.s[action](w.fuel, w.rent), (d) => ({ words, undo: () => w.s.undoCategoryDeletion(d), text: ({ changed }: CategoryBack) => categoryBackText('Fuel', changed) }));
const many = (w: World) => [w.plain.id, w.waiting.id, w.split.id, w.out.id];
/** As the screens do them. */
const ACTIONS: Record<string, (w: World) => Promise<Undoable | null>> = {
  assign: (w) => undoable(() => w.s.assign(w.food, M, 500), (d) => d && { words, undo: () => w.s.undoAssigned(d) }),
  move: (w) => undoable(() => w.s.moveMoney(w.fuel, w.rent, M, 40), (d) => d && { words, undo: () => w.s.undoAssigned(d) }),
  'delete a category': byCategory('deleteCategory'),
  'merge categories': byCategory('mergeCategories'),
  'delete a group': (w) => undoable(() => w.s.deleteGroup(w.group.id), (d) => ({ words, undo: () => w.s.undoGroupDeletion(d) })),
  'delete a transfer': (w) => undoable(() => w.s.deleteTransaction(w.back.id), (d) => ({ undo: () => w.s.undoDeletion(d) })),
  'delete a split with a photo': (w) => undoable(() => w.s.deleteTransaction(w.split.id), (d) => ({ undo: () => w.s.undoDeletion(d) })),
  'delete many': (w) => undoable(() => w.s.deleteMany(many(w)), (d) => ({ words, undo: () => w.s.undoDeletions(d), text: (u: Undone) => undoneText('delete', u) })),
  'give many a category': (w) => undoable(() => w.s.changeCategory(many(w), w.food), (d) => ({ words, undo: () => w.s.undoCategoryChange(d), text: (u: Undone) => undoneText('category', u) })),
};
/** A new row has another id each time. */
const withoutIds = (key: string, value: unknown) => (key === 'id' ? undefined : value);
const NAMES = Object.keys(ACTIONS);
/** How the n-th request and all after it, or only that one, go wrong. */
const HOW = ['unsent', 'unheard'] as const;

describe.each(NAMES)('%s', (name) => {
  const act = ACTIONS[name];

  test('is one call, with one more for Undo, and all is as before', async () => {
    const w = await used();
    const before = await w.figures();
    const done = await act(w);
    expect(w.net.asked.filter((k) => k === 'commit')).toHaveLength(1);
    await w.expectWhole();
    expect(await w.figures()).not.toEqual(before);
    expect(await done!.undo()).toBeUndefined();
    expect(w.net.asked.filter((k) => k === 'commit')).toHaveLength(2);
    expect(await w.figures()).toEqual(before);
    await w.expectWhole();
  });

  test.each(HOW)('the line is gone from any request on (%s): done or not, and Undo leaves all as before', async (how) => {
    const w = await used();
    await act(w);
    const requests = w.net.asked.length;
    const after = JSON.stringify(await w.figures(), withoutIds);
    for (let n = 1; n <= requests; n++) {
      const x = await used();
      const was = await x.figures();
      x.net.fate = (k) => (k >= n ? how : null);
      const done = await act(x).catch((e: Error) => {
        expect(e.message).toBe("The server didn't answer. Check your connection and try again.");
        return null;
      });
      // Only the call that writes leaves a doubt.
      expect([n, done !== null]).toEqual([n, n === requests]);
      x.net.fate = () => null;
      if (done) {
        if (how === 'unheard') expect(JSON.stringify(await x.figures(), withoutIds)).toBe(after);
        else expect(await x.figures()).toEqual(was);
        x.net.fate = () => how;
        await expect(done.undo()).rejects.toThrow();
        await expect(done.undo()).rejects.toThrow();
        x.net.fate = () => null;
        expect(await done.undo()).toBeUndefined();
      }
      expect(await x.figures()).toEqual(was);
      await x.expectWhole();
    }
  });

  test.each(HOW)('the line is gone from any request of its Undo on (%s): trying again undoes it once', async (how) => {
    const w = await used();
    const done = await act(w);
    const first = w.net.asked.length;
    await done!.undo();
    const requests = w.net.asked.length - first;
    for (let n = 1; n <= requests; n++) {
      const x = await used();
      const was = await x.figures();
      const mine = await act(x);
      x.net.reset();
      x.net.fate = (k) => (k >= n ? how : null);
      await expect(mine!.undo()).rejects.toThrow("The server didn't answer");
      x.net.fate = () => null;
      expect(await mine!.undo()).toBeUndefined();
      expect(await x.figures()).toEqual(was);
      await x.expectWhole();
    }
  });
});

/** A phone of the same owner, which has everything. */
async function pocket() {
  const p = await phone(theServer().connect(), BUDGET);
  expect(await p.sync()).toMatchObject({ status: 'idle' });
  return p;
}

/** What another device does at the same moment, and what of it has to be there in the end. */
const OTHERS: Record<string, { act: (w: World) => Promise<unknown>; expect: (w: World, isUndone: boolean) => Promise<unknown> }> = {
  'gives Rent more money': {
    act: async (w) => w.others.assignMany(M, { [w.rent]: 1_000_000 }),
    expect: async (w) => {
      const all = await w.inner.list<Assignment>('assignments', { month: M });
      expect([1_049_000, 1_049_500]).toContain(all.reduce((n, a) => n + a.amountIqd, 0));
    },
  },
  'enters a payment in Fuel': {
    // The category can be gone there as well by now.
    act: (w) => w.others.addTransaction({ accountId: w.cash.id, date: D, amount: -1, categoryId: w.fuel, name: 'theirs' }).catch((e: Error) => expect(e.message).toBe('Category not found')),
    expect: async (w) => {
      for (const t of await w.inner.list<Transaction>('transactions', { name: 'theirs' })) expect(await w.inner.get<Category>('categories', t.categoryId!)).not.toBeNull();
    },
  },
  'changes the amount of a payment and reconciles it': {
    act: (w) => w.patch(w.plain.id, { amount: -8_000, amountIqd: -8_000, cleared: 'reconciled' }),
    expect: async (w) => expect(await w.inner.get('transactions', w.plain.id)).toMatchObject({ amount: -8_000, cleared: 'reconciled' }),
  },
  'gives a payment another category': {
    act: (w) => w.patch(w.plain.id, { categoryId: w.cat('bank_fees') }),
    expect: async (w, isUndone) => {
      const t = await w.inner.get<Transaction>('transactions', w.plain.id);
      if (t || isUndone) expect([w.cat('bank_fees'), ...(isUndone ? [] : [w.food])]).toContain(t?.categoryId);
    },
  },
};

describe.each(NAMES)('%s, with another device at the same moment', (name) => {
  test.each(Object.keys(OTHERS))('it %s before any request, of the action or its Undo', async (what) => {
    for (const isUndo of [false, true])
      for (let n = 1, isOver = false; !isOver; n++) {
        const w = await used();
        const done = isUndo ? await ACTIONS[name](w) : null;
        w.net.reset();
        isOver = true;
        w.net.before = async (k) => {
          if (k !== n) return;
          isOver = false;
          await OTHERS[what].act(w);
          // Its clock is an hour ahead.
          if (n % 2)
            for (const t of ['transactions', 'assignments'])
              await theServer().pg.query(`update ${t} set updated_at = updated_at + interval '1 hour' where updated_at = (select max(updated_at) from ${t})`);
        };
        const outcome = await (isUndo ? done!.undo() : ACTIONS[name](w)).catch((e: Error) => e);
        if (isOver) break;
        if (outcome instanceof Error) expect(outcome.message).toMatch(/meanwhile|at the same moment/);
        await w.expectWhole();
        await OTHERS[what].expect(w, isUndo);
        if (isUndo || !outcome || typeof outcome !== 'object' || !('undo' in outcome)) continue;
        // Undone, or refused; never by half.
        w.net.reset();
        await outcome.undo().catch((e: Error) => expect(e.message).toMatch(/meanwhile/));
        await w.expectWhole();
        await OTHERS[what].expect(w, true);
      }
  });
});

describe('a phone that did things while it was offline sends them at the same moment', () => {
  test.each(NAMES)('%s: it comes before any request; both have the same in the end, and nothing is there by half', async (name) => {
    for (const hours of [-1, 1])
      for (const isUndo of [false, true])
        for (let n = 1, isOver = false; !isOver; n++) {
          const w = await used();
          const p = await pocket();
          const done = isUndo ? await ACTIONS[name](w) : null;
          jest.useFakeTimers({ now: Date.now() + hours * 3_600_000, doNotFake: ['setTimeout', 'setInterval', 'setImmediate', 'nextTick', 'queueMicrotask', 'performance'] });
          await p.services.updateTransaction(w.plain.id, { amount: -8_000 });
          await p.services.moveMoney(w.fuel, w.rent, M, 7);
          await p.services.addTransaction({ accountId: w.cash.id, date: D, amount: -1, categoryId: w.rent, payeeName: 'Station' });
          jest.useRealTimers();
          w.net.reset();
          isOver = true;
          w.net.before = async (k) => {
            if (k !== n) return;
            isOver = false;
            await p.sync();
          };
          const outcome = await (isUndo ? done!.undo() : ACTIONS[name](w)).catch((e: Error) => e);
          if (isOver) break;
          if (outcome instanceof Error) expect(outcome.message).toMatch(/meanwhile|at the same moment/);
          w.net.reset();
          if (!isUndo && outcome && typeof outcome === 'object' && 'undo' in outcome) await outcome.undo().catch((e: Error) => expect(e.message).toMatch(/meanwhile/));
          await p.sync();
          const { loose } = await readBackup(await exportJson(w.inner, NOW));
          // What a phone wrote in a category that was deleted meanwhile is the only thing that can be left there (as between two phones).
          expect({ ...loose, noCategory: 0 }).toEqual({ noAccount: 0, noCategory: 0, noPayee: 0, noGroup: 0, noOtherSide: 0, wrongSplit: 0 });
          expect(await contentOf((t) => p.repo.list(t))).toEqual(await contentOf((t) => w.inner.list(t)));
          const assigned = (await w.inner.list<Assignment>('assignments')).reduce((sum, a) => sum + a.amountIqd, 0);
          expect({ n, hours, isUndo, assigned }).toEqual({ n, hours, isUndo, assigned: 50_000 });
        }
  });
});

describe('one by one', () => {
  test('a category that is deleted leaves no assigned amount behind, not even of nothing', async () => {
    const w = await used();
    await w.s.assign(w.fuel, '2026-09', 5);
    await w.s.assign(w.fuel, '2026-09', 0);
    await w.s.deleteCategory(w.fuel, w.rent);
    expect(await w.inner.list<Assignment>('assignments', { categoryId: w.fuel })).toEqual([]);
    await w.expectWhole();
  });

  test.each(HOW)('a move whose answer is lost (%s), then the same again: it knows what became of the first', async (how) => {
    const w = await used();
    w.net.fate = (_n, kind) => (kind === 'commit' ? how : null);
    const first = await ACTIONS.move(w);
    w.net.reset();
    // The plan on the screen can't have changed yet.
    const seen = (id: string) => (id === w.fuel ? 40_000 : 9_000);
    const again = w.s.moveMoney(w.fuel, w.rent, M, 40, seen);
    if (how === 'unheard') await expect(again).rejects.toThrow('The amounts were changed meanwhile. Please look again.');
    else await again;
    expect([await w.amount(w.fuel), await w.amount(w.rent)]).toEqual([39_960, 9_040]);
    if (how === 'unsent') return;
    await first!.undo();
    expect([await w.amount(w.fuel), await w.amount(w.rent)]).toEqual([40_000, 9_000]);
  });

  test('half a transfer never goes: the answer is lost, and what is sent again is refused', async () => {
    const w = await used();
    const was = await w.figures();
    w.net.fate = (_n, kind) => (kind === 'commit' ? (w.net.asked.filter((k) => k === 'commit').length === 1 ? 'unheard' : 500) : null);
    const done = await ACTIONS['delete a transfer'](w);
    expect([await w.inner.get('transactions', w.out.id), await w.inner.get('transactions', w.back.id)]).toEqual([null, null]);
    expect(done).not.toBeNull();
    w.net.reset();
    await done!.undo();
    expect(await w.figures()).toEqual(was);
  });

  test('nor when another device is faster at one side, and then the server refuses: nothing is deleted', async () => {
    const w = await used();
    let n = 0;
    w.net.before = async (_n, kind) => kind === 'commit' && ++n === 1 && w.patch(w.out.id, { name: 'theirs' });
    w.net.fate = (_n, kind) => (kind === 'commit' && n === 2 ? 500 : null);
    await expect(ACTIONS['delete a transfer'](w)).rejects.toThrow("The server couldn't do this. Please try again.");
    expect(n).toBe(2);
    expect([await w.inner.get('transactions', w.out.id), await w.inner.get('transactions', w.back.id)]).toEqual([expect.objectContaining({ name: 'theirs' }), expect.anything()]);
  });

  test.each([true, false])('another device assigns something right after a move (its answer is lost: %s): Undo leaves both sides', async (isLost) => {
    const w = await used();
    let n = 0;
    w.net.after = async (_n, kind) => kind === 'commit' && ++n === 1 && w.others.assign(w.rent, M, 77);
    w.net.fate = (_n, kind) => (kind === 'commit' && isLost ? 'unheard' : null);
    const done = await ACTIONS.move(w);
    w.net.reset();
    await expect(done!.undo()).rejects.toThrow("The amount for Rent was changed meanwhile, so this isn't undone.");
    expect([await w.amount(w.fuel), await w.amount(w.rent)]).toEqual([39_960, 77]);
  });

  test('another device changes a category right after the write, before its lost answer: Undo leaves it, and says so', async () => {
    const w = await used();
    w.net.fate = (_n, kind) => (kind === 'commit' ? 'unheard' : null);
    w.net.after = async (_n, kind) => kind === 'commit' && w.net.asked.filter((k) => k === 'commit').length === 1 && w.patch(w.plain.id, { categoryId: w.rent });
    const done = await ACTIONS['give many a category'](w);
    w.net.reset();
    expect(await done!.undo()).toMatch(/^1 payment is as it was\. 1 stays as it is: /);
    expect((await w.inner.get<Transaction>('transactions', w.plain.id))!.categoryId).toBe(w.rent);
    expect((await w.inner.get<Transaction>('transactions', w.waiting.id))!.categoryId).toBe(w.fuel);
  });

  test('an undo that fails and is tried again leaves the category and the reconciled state that another device chose in between', async () => {
    const w = await used();
    const done = await ACTIONS['delete a category'](w);
    w.net.reset();
    w.net.fate = (_n, kind) => (kind === 'commit' ? 'unsent' : null);
    await expect(done!.undo()).rejects.toThrow("The server didn't answer");
    w.net.reset();
    await w.patch(w.plain.id, { categoryId: w.food, cleared: 'reconciled' });
    expect(await done!.undo()).toBe('Category Fuel is back. 1 payment stays as it is: changed meanwhile.');
    expect(await w.inner.get('transactions', w.plain.id)).toMatchObject({ categoryId: w.food, cleared: 'reconciled' });
  });

  test.each(NAMES)("%s that the server refuses, or its undo: the owner never reads the database's words, and nothing is changed", async (name) => {
    const w = await used();
    const was = await w.figures();
    w.net.fate = (_n, kind) => (kind === 'commit' ? 500 : null);
    await expect(ACTIONS[name](w)).rejects.toThrow("The server couldn't do this. Please try again.");
    expect(await w.figures()).toEqual(was);
    w.net.reset();
    const done = await ACTIONS[name](w);
    const after = await w.figures();
    w.net.fate = (_n, kind) => (kind === 'commit' ? 500 : null);
    await expect(done!.undo()).rejects.toThrow("The server couldn't do this. Please try again.");
    expect(await w.figures()).toEqual(after);
    w.net.reset();
    await done!.undo();
    expect(await w.figures()).toEqual(was);
  });
});

/** The hosted server ends a statement of a signed-in user after 8 seconds. */
const LIMIT_MS = 8_000;
test.each([500, 5_000])('%i payments, half of them transfers and splits: each action is one call, far from what the server allows', async (count) => {
  const w = await used();
  const transactions: object[] = [];
  const subtransactions: object[] = [];
  const id = (kind: number, i: number) => `01900000-0000-7000-8${kind}00-${String(i).padStart(12, '0')}`;
  const row = { date: D, time: null, amount: -10, amountIqd: -10, rateMilli: 1000, payeeId: null, name: null, transferPeerId: null, transferAccountId: null, cleared: 'uncleared', approved: true, flag: null, scheduleId: null };
  for (let i = 0; i < count; i++) {
    const kind = i % 4 === 0 ? 'split' : i % 4 === 1 ? 'transfer' : 'normal';
    transactions.push({ ...row, id: id(1, i), accountId: w.cash.id, kind, categoryId: kind === 'normal' ? w.fuel : null, ...(kind === 'transfer' && { transferPeerId: id(2, i), transferAccountId: w.card.id }) });
    if (kind === 'transfer') transactions.push({ ...row, id: id(2, i), accountId: w.card.id, kind, categoryId: null, amount: 10, amountIqd: 10, transferPeerId: id(1, i), transferAccountId: w.cash.id });
    if (kind === 'split') for (const n of [3, 4]) subtransactions.push({ id: id(n, i), transactionId: id(1, i), categoryId: n === 3 ? w.fuel : w.rent, amount: -5, amountIqd: -5, name: null });
  }
  const size = (rows: object[], n: number) => Array.from({ length: Math.ceil(rows.length / n) }, (_, i) => rows.slice(i * n, (i + 1) * n));
  for (const rows of size(transactions, 1000)) await w.inner.upsertMany('transactions', rows as never);
  for (const rows of size(subtransactions, 1000)) await w.inner.upsertMany('subtransactions', rows as never);
  const was = await contentOf((t) => w.inner.list(t));
  const ids = transactions.filter((t) => (t as Transaction).accountId === w.cash.id).map((t) => (t as Transaction).id);

  const commits: { ms: number; kb: number; lists: number }[] = [];
  const { rpc } = w.client;
  w.client.rpc = ((name: string, args: unknown) => {
    const from = Date.now();
    return Promise.resolve(rpc(name, args as never)).then((r) => (commits.push({ ms: Date.now() - from, kb: Math.round(JSON.stringify(args).length / 1024), lists: (args as Call).p_expected.sets.length }), r));
  }) as unknown as typeof rpc;
  const steps: [string, () => Promise<unknown>][] = [];
  let done: never;
  steps.push(['delete many', async () => (done = (await w.s.deleteMany(ids)) as never)], ['undo', () => w.s.undoDeletions(done)]);
  steps.push(['give many a category', async () => (done = (await w.s.changeCategory(ids, w.food)) as never)], ['undo', () => w.s.undoCategoryChange(done)]);
  steps.push(['delete a category', async () => (done = (await w.s.deleteCategory(w.fuel, w.rent)) as never)], ['undo', () => w.s.undoCategoryDeletion(done)]);
  for (const [step, run] of steps) {
    await run();
    expect(commits).toHaveLength(1);
    const [c] = commits.splice(0);
    expect({ step, isFast: c.ms < LIMIT_MS / (count === 500 ? 4 : 1), isSmall: c.kb < 4_000 && c.lists < 10 }).toEqual({ step, isFast: true, isSmall: true });
  }
  const now = await contentOf((t) => w.inner.list(t));
  expect({ ...now, assignments: now.assignments.filter((a) => a.amountIqd !== 0) }).toEqual({ ...was, assignments: was.assignments.filter((a) => a.amountIqd !== 0) });
});
