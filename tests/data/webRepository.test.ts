/**
 * @jest-environment node
 */
// The web's own repository on Postgres with the real migrations: it behaves as the phone's, and other devices, refusals and lost answers
// change nothing by half.
import { Overtaken, Unanswered } from '../../src/data/repository';
import { createSupabaseRepository } from '../../src/data/supabaseRepository';
import type { Account, Assignment, Category, Payee, Transaction } from '../../src/domain/types';
import { LOGIN_NOT_RENEWED } from '../../src/platform/limitedFetch';
import { phone, type PgServer, pgServer } from '../support/pgServer';
import { CONTRACT_BUDGET, describeRepositoryContract } from '../support/repositoryContract';

let server: PgServer;
beforeAll(async () => void (server = await pgServer()), 60_000);
afterAll(() => server.close());

/** A client of its own each time, for its clock must not know the times of the test before. */
async function web() {
  const { client, net } = server.connect();
  await client.rpc('create_budget', { p_id: CONTRACT_BUDGET, p_name: 'Home' });
  return { repo: createSupabaseRepository(client, CONTRACT_BUDGET), net, client };
}

describeRepositoryContract('supabase on Postgres', async () => {
  await server.restart();
  return (await web()).repo;
});

describe('several devices', () => {
  const M = '2026-12';
  const cat = (n: number) => `aaaaaaaa-0000-4000-8000-00000000c00${n}`;
  const amounts = async (repo: Awaited<ReturnType<typeof web>>['repo']) =>
    Object.fromEntries((await repo.list<Assignment>('assignments')).map((a) => [Number(a.categoryId.slice(-1)), a.amountIqd]));
  beforeEach(() => server.restart(), 20_000);
  async function two() {
    const [a, b] = [await web(), await web()];
    await a.repo.upsertMany<Assignment>('assignments', [{ categoryId: cat(1), month: M, amountIqd: 100 }, { categoryId: cat(2), month: M, amountIqd: 30 }]);
    a.net.reset();
    const place = async (r: typeof a.repo, n: number) => (await r.list<Assignment>('assignments', { categoryId: cat(n) }))[0];
    /** Moves 40, on what is there. */
    const move = (r = a.repo) =>
      r.transaction(async (tx) => {
        const [from, to] = [await place(tx, 1), await place(tx, 2)];
        await tx.upsertMany<Assignment>('assignments', [{ ...from, amountIqd: from.amountIqd - 40 }, { ...to, amountIqd: to.amountIqd + 40 }]);
        return [from.amountIqd, to.amountIqd];
      });
    return { a, b, move, place };
  }

  test('a transaction is one call, with only the columns that change', async () => {
    const { a, move } = await two();
    const rpc = jest.spyOn(server.pg, 'query');
    await move();
    expect(a.net.asked).toEqual(['read', 'read', 'commit']);
    const [, args] = rpc.mock.calls.find(([sql]) => sql.includes('commit_changes'))!;
    expect(JSON.parse(args![2] as string)).toEqual([{ table: 'assignments', is_new: false, rows: [60, 70].map((amount_iqd) => ({ id: expect.any(String), updated_at: expect.any(String), amount_iqd })) }]);
    rpc.mockRestore();
    await a.repo.transaction((tx) => tx.list('assignments'));
    expect(a.net.asked).toEqual(['read', 'read', 'commit', 'read']);
  });

  test.each([1, 2, 3])('another device, whose clock is ahead or behind, moves money too before request %i: both moves are there', async (n) => {
    let chance = 0;
    const random = jest.spyOn(Math, 'random').mockImplementation(() => (chance += 0.37) % 1);
    for (const isAhead of [true, false]) {
      await server.restart();
      const { a, b, move } = await two();
      if (isAhead) await server.pg.query(`update assignments set updated_at = now() + interval '1 hour'`);
      a.net.before = async (k) => (k === n ? move(b.repo) : undefined);
      await move();
      expect(await amounts(a.repo)).toEqual({ 1: 20, 2: 110 });
    }
    random.mockRestore();
  });

  test('another device makes the row first: the amounts add up', async () => {
    const { a, b, place } = await two();
    const add = (r: typeof a.repo, amount: number) =>
      r.transaction(async (tx) => tx.upsert<Assignment>('assignments', { categoryId: cat(3), month: M, amountIqd: ((await place(tx, 3))?.amountIqd ?? 0) + amount }));
    a.net.before = async (k) => (k === 2 ? add(b.repo, 5) : undefined);
    await add(a.repo, 40);
    expect(await amounts(a.repo)).toEqual({ 1: 100, 2: 30, 3: 45 });
  });

  test('a row that joins a list which was only read makes it begin anew', async () => {
    const { a, b } = await two();
    a.net.before = async (k) => (k === 2 ? b.repo.upsert<Payee>('payees', { name: 'Late', defaultCategoryId: null }) : undefined);
    const run = jest.fn(async (tx: typeof a.repo) => tx.upsert<Payee>('payees', { name: `Payee ${(await tx.list('payees')).length}`, defaultCategoryId: null }));
    expect((await a.repo.transaction(run)).name).toBe('Payee 1');
    expect(run).toHaveBeenCalledTimes(2);
  });

  test('a row that changes between two reads of one transaction makes it begin anew', async () => {
    const { a, b, move, place } = await two();
    a.net.before = async (k) => (k === 2 ? move(b.repo) : undefined);
    const seen = await a.repo.transaction(async (tx) => [(await place(tx, 1)).amountIqd, ...(await tx.list<Assignment>('assignments')).map((x) => x.amountIqd)]);
    expect(seen.sort((x, y) => x - y)).toEqual([60, 60, 70]);
  });

  test('always another device first: after three runs nothing is written, and the screens read again', async () => {
    const { a, b, move, place } = await two();
    const seen: string[] = [];
    a.repo.onChange((t) => seen.push(t));
    a.net.before = async (_n, kind) => (kind === 'commit' ? b.repo.upsert<Assignment>('assignments', { ...(await place(b.repo, 1)), amountIqd: 500 }) : undefined);
    await expect(move()).rejects.toThrow(new Overtaken());
    expect(a.net.asked.filter((k) => k === 'commit')).toHaveLength(3);
    expect(await amounts(b.repo)).toEqual({ 1: 500, 2: 30 });
    expect(seen).toEqual(expect.arrayContaining(['assignments', 'transactions']));
  });

  describe('the answer is lost', () => {
    const lost = 3;
    test.each(['unsent', 'unheard'] as const)('once (%s): the same call again, and it is done once', async (how) => {
      const { a, move } = await two();
      a.net.fate = (n) => (n === lost ? how : null);
      expect(await move()).toEqual([100, 30]);
      expect(await amounts(a.repo)).toEqual({ 1: 60, 2: 70 });
    });
    test('and another device changes one of the rows before it is sent again: not twice', async () => {
      const { a, b, move, place } = await two();
      a.net.fate = (n) => (n === lost ? 'unheard' : null);
      a.net.after = async (n) => (n === lost ? b.repo.upsert<Assignment>('assignments', { ...(await place(b.repo, 1)), amountIqd: 500 }) : undefined);
      expect(await move()).toEqual([100, 30]);
      expect(await amounts(b.repo)).toEqual({ 1: 500, 2: 70 });
    });
    test('and it had not arrived, and another device moved money in between: both moves', async () => {
      const { a, b, move } = await two();
      a.net.fate = (n) => (n === lost ? 'unsent' : null);
      a.net.before = async (n) => (n === lost + 1 ? move(b.repo) : undefined);
      expect(await move()).toEqual([60, 70]);
      expect(await amounts(a.repo)).toEqual({ 1: 20, 2: 110 });
    });
    test.each(['unsent', 'unheard'] as const)('for good (%s): it says so with what was to be done, and finds out later', async (how) => {
      const { a, move } = await two();
      const seen: string[] = [];
      a.repo.onChange((t) => seen.push(t));
      a.net.fate = (n) => (n >= lost ? how : null);
      const e = (await move().catch((x) => x)) as Unanswered;
      expect(e).toBeInstanceOf(Unanswered);
      expect(e.result).toEqual([100, 30]);
      expect(e.changes.map(({ was, now }) => [was!.amountIqd, now.amountIqd])).toEqual([[100, 60], [30, 70]]);
      expect(seen).toEqual(['assignments']);
      await expect(e.settle()).rejects.toThrow("The server didn't answer.");
      a.net.fate = () => null;
      expect(await e.settle()).toBe('done');
      expect(await e.settle()).toBe('done');
      expect(await amounts(a.repo)).toEqual({ 1: 60, 2: 70 });
    });
    test('for good, and other devices changed all: never, when it had not arrived and one row is older; unknown when each is newer', async () => {
      const { a, b, move, place } = await two();
      a.net.fate = (n) => (n >= lost ? 'unsent' : null);
      const e = (await move().catch((x) => x)) as Unanswered;
      a.net.fate = () => null;
      await b.repo.upsert<Assignment>('assignments', { ...(await place(b.repo, 1)), amountIqd: 500 });
      expect(await e.settle()).toBe('never');
      await b.repo.upsert<Assignment>('assignments', { ...(await place(b.repo, 2)), amountIqd: 5 });
      expect(await e.settle()).toBe('unknown');
      expect(await amounts(b.repo)).toEqual({ 1: 500, 2: 5 });
    });
    test('a request that arrives only later finds that its turn is over', async () => {
      const { a, b, move, place } = await two();
      const calls = jest.spyOn(server.pg, 'query');
      await move();
      const [sql, args] = calls.mock.calls.find(([q]) => q.includes('commit_changes'))!;
      calls.mockRestore();
      await b.repo.upsert<Assignment>('assignments', { ...(await place(b.repo, 1)), amountIqd: 100 });
      await server.pg.query(sql, args);
      expect(await amounts(a.repo)).toEqual({ 1: 100, 2: 70 });
    });
    test('a refusal of the second sending says nothing about the first', async () => {
      const { a, move } = await two();
      a.net.fate = (n) => (n === lost ? 'unheard' : n === lost + 1 ? 500 : null);
      const e = (await move().catch((x) => x)) as Unanswered;
      expect(e).toBeInstanceOf(Unanswered);
      expect(await e.settle()).toBe('done');
    });
  });

  test("a refusal writes nothing, and its text never is the database's", async () => {
    const { a, move } = await two();
    const words = /^The server couldn't do this\. Please try again\.$/;
    a.net.fate = (n) => (n === 3 ? 500 : null);
    await expect(move()).rejects.toMatchObject({ message: expect.stringMatching(words), code: '57014', status: 500 });
    expect(await amounts(a.repo)).toEqual({ 1: 100, 2: 30 });
    a.net.reset();
    a.net.fate = () => 500;
    await expect(a.repo.list('assignments')).rejects.toThrow(words);
    await expect(a.repo.get('assignments', cat(1))).rejects.toThrow(words);
    a.net.fate = () => 'unsent';
    await expect(move()).rejects.toThrow("The server didn't answer. Check your connection and try again.");
    a.net.fate = () => null;
    await expect(a.repo.upsert<Account>('accounts', { name: 'X', type: 'nonsense' } as never)).rejects.toThrow(words);
    expect(await a.repo.list('accounts')).toEqual([]);
  });

  test('two devices do the same in the same millisecond: both count', async () => {
    const { a, move } = await two();
    const [b, c] = [await web(), await web()];
    const now = jest.spyOn(Date, 'now').mockReturnValue(Date.now() + 5_000);
    let r = 0;
    const random = jest.spyOn(Math, 'random').mockImplementation(() => (r += 0.01) % 1);
    b.net.before = async (n) => n === 3 && move(c.repo);
    await move(b.repo);
    now.mockRestore();
    random.mockRestore();
    expect(await amounts(a.repo)).toEqual({ 1: 20, 2: 110 });
  });

  test.each(['55P03', '40P01'])('the server waited too long for another one (%s): it runs again', async (code) => {
    const { a, move } = await two();
    const { client } = a;
    const { rpc } = client;
    client.rpc = (async () => {
      client.rpc = rpc;
      return { data: null, error: { message: 'canceling statement due to lock timeout', code }, status: 500 };
    }) as never;
    await move();
    expect(await amounts(a.repo)).toEqual({ 1: 60, 2: 70 });
  });

  test('a call that never went up, for the login could not be renewed, is not one that may be done', async () => {
    const { a, move } = await two();
    const { client } = a;
    const { rpc } = client;
    const NOT_RENEWED = { data: null, error: { message: `AbortError: ${LOGIN_NOT_RENEWED}` }, status: 0 };
    client.rpc = (async () => NOT_RENEWED) as never;
    const e = await move().catch((x) => x);
    expect([e.message, e instanceof Unanswered]).toEqual([LOGIN_NOT_RENEWED, false]);
    // After one that nobody answered it says nothing about that one.
    let n = 0;
    client.rpc = ((...args: Parameters<typeof rpc>) => (++n === 1 ? Promise.resolve(rpc(...args)).then(() => ({ data: null, error: { message: 'TypeError: Failed to fetch' }, status: 0 })) : Promise.resolve(NOT_RENEWED))) as never;
    expect(await move().catch((x) => x)).toBeInstanceOf(Unanswered);
    client.rpc = rpc;
    expect(await amounts(a.repo)).toEqual({ 1: 60, 2: 70 });
  });

  test('another device deletes a payment, or changes it, while many get a category: that stays', async () => {
    const { a, b } = await two();
    const rows = await a.repo.upsertMany<Transaction>('transactions', [1, 2, 3].map((n) => ({ accountId: cat(9), date: '2026-12-01', amount: -n, amountIqd: -n }) as never));
    a.net.reset();
    a.net.before = async (n) => {
      if (n !== 2) return;
      await b.repo.softDelete('transactions', rows[0].id);
      await b.repo.updateMany<Transaction>('transactions', [rows[1].id], { amount: -9, amountIqd: -9 });
    };
    await a.repo.updateMany<Transaction>('transactions', rows.map((r) => r.id), { categoryId: cat(1) });
    expect((await b.repo.list<Transaction>('transactions')).map((t) => [t.amount, t.categoryId]).sort()).toEqual([[-3, cat(1)], [-9, cat(1)]]);
  });

  test("the times in the server's microseconds: a phone that changed the row in the same millisecond ends with the same as the web", async () => {
    const { a, place } = await two();
    const p = await phone(server.connect(), CONTRACT_BUDGET);
    await p.sync();
    for (const isPhoneLast of [false, true]) {
      const now = jest.spyOn(Date, 'now').mockReturnValue(Date.now() + 60_000);
      const row = await place(a.repo, 1);
      const web = () => a.repo.updateMany<Assignment>('assignments', [row.id], { amountIqd: 1 });
      const onPhone = async () => void (await p.services.assign(cat(1), M, 2));
      await onPhone();
      if (isPhoneLast) await p.sync();
      await web();
      now.mockRestore();
      expect(await p.sync()).toMatchObject({ status: 'idle' });
      await p.sync();
      const [there, here] = [await place(a.repo, 1), await place(p.repo, 1)];
      expect(here).toEqual(there);
      expect(there.updatedAt).toMatch(/\.\d{3}Z$/);
      // Both can go on from there.
      await p.services.assign(cat(1), M, 3);
      await p.sync();
      expect((await place(a.repo, 1)).amountIqd).toBe(3);
      await a.repo.updateMany<Assignment>('assignments', [row.id], { amountIqd: 4 });
      await p.sync();
      expect((await place(p.repo, 1)).amountIqd).toBe(4);
    }
  });

  test('a place in the plan can go and be filled again in one transaction', async () => {
    const { a, place } = await two();
    await a.repo.transaction(async (tx) => {
      const old = await place(tx, 1);
      await tx.softDelete('assignments', old.id);
      await tx.upsert<Assignment>('assignments', { categoryId: cat(1), month: M, amountIqd: 7 });
    });
    expect(await amounts(a.repo)).toEqual({ 1: 7, 2: 30 });
  });

  test('more rows than a request reads, or an address names', async () => {
    const { a } = await two();
    const rows = await a.repo.upsertMany<Category>('categories', Array.from({ length: 1_250 }, (_, i) => ({ groupId: cat(8), name: `C${i}`, sort: i, hidden: false, icon: null, color: null, systemKey: null, target: null })));
    await a.repo.transaction(async (tx) => {
      expect(await tx.list('categories')).toHaveLength(1_250);
      await tx.updateMany<Category>('categories', rows.map((r) => r.id), { hidden: true });
    });
    expect(await a.repo.list<Category>('categories', { hidden: true })).toHaveLength(1_250);
  });
});
