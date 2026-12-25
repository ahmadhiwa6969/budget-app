/**
 * @jest-environment node
 */
import { ALL_TABLES } from '../../src/data/repository';
import { readOutbox, readSettings } from '../../src/data/sqliteRepository';
import { createSyncEngine, type RemoteStore, supabaseRemote, type SyncStatus } from '../../src/data/sync/syncEngine';
import type { Account, Transaction } from '../../src/domain/types';
import { BUDGET, fullBudget } from '../support/fullBudget';
import { contentOf, type PgServer, pgServer, phone } from '../support/pgServer';

// Runs that end before the server's answer is there: what was stored without one, and what comes too late.

jest.setTimeout(60_000);
let server: PgServer;
beforeAll(async () => void (server = await pgServer()), 60_000);
beforeEach(() => server.restart(), 20_000);
afterAll(() => server.close());

/** All rows as the server has them, with its own stamps: a change of those makes every other device fetch the row again. */
async function stored(): Promise<Record<string, unknown>> {
  const out: Record<string, unknown> = {};
  for (const t of ALL_TABLES) out[t] = (await server.pg.query<{ j: unknown }>(`select coalesce(json_agg(t order by id), '[]') as j from ${t} t`)).rows[0].j;
  return out;
}

describe('a push that was stored, but whose answer was lost', () => {
  test('is sent again without changing anything: every table, deleted rows, order', async () => {
    const mine = await fullBudget();
    const engine = createSyncEngine({ db: mine.db, repo: mine.repo, remote: supabaseRemote(server.client, BUDGET), budgetId: BUDGET });
    const rowsBefore = await contentOf((t) => mine.repo.list(t));
    // Each push loses its answer the first time.
    const lost = new Set<string>();
    let isLost = false;
    server.net.loseAnswer = (table, rows) => {
      const key = `${table} ${rows.map((r) => `${r.id}${r.updated_at}`)}`;
      isLost = !lost.has(key);
      lost.add(key);
      return isLost;
    };
    let runs = 0;
    for (let status: SyncStatus = 'offline'; status !== 'idle'; runs++) {
      const before = await stored();
      server.net.pushes = [];
      status = (await engine.syncNow()).status;
      if (runs > 0) {
        // The first push of this run is the one from before, and the server still has it as it was.
        const [again] = server.net.pushes;
        const ids = new Set(again.rows.map((r) => r.id));
        const of = (all: Record<string, unknown>) => (all[again.table] as { id: string }[]).filter((r) => ids.has(r.id));
        expect(of(before)).toHaveLength(ids.size);
        expect(of(await stored())).toEqual(of(before));
      }
      expect(status).toBe(isLost ? 'offline' : 'idle');
      if (runs > 100) throw new Error('no end');
    }
    expect(runs).toBeGreaterThan(10);
    expect(server.net.refused).toEqual([]);
    expect(await readOutbox(mine.db, 10)).toEqual([]);
    expect(await contentOf((t) => mine.repo.list(t))).toEqual(rowsBefore);
    expect(await contentOf((t) => server.rows(t))).toEqual(rowsBefore);
    const deleted = (await server.rows('transactions')).filter((r) => r.deleted);
    expect(deleted.length).toBeGreaterThan(0);

    server.net.loseAnswer = () => false;
    const other = await phone(server, BUDGET);
    expect(await other.sync()).toMatchObject({ status: 'idle' });
    expect(await contentOf((t) => other.repo.list(t))).toEqual(rowsBefore);
  });

  test('does not undo what happened in between: an edit here, a deletion here, a newer edit on another device', async () => {
    const a = await phone(server, BUDGET);
    await a.services.seedBudget('Home', ['Rent']);
    const cash = await a.services.createAccount({ name: 'Cash', type: 'cash', currency: 'IQD', startingBalance: 0 });
    const pay = (amount: number) => a.services.addTransaction({ accountId: cash.id, date: '2026-12-01', amount });
    const [edited, deleted, theirs] = [await pay(-1), await pay(-2), await pay(-3)];
    server.net.loseAnswer = (table) => table === 'transactions';
    expect(await a.sync()).toMatchObject({ status: 'offline' });
    server.net.loseAnswer = () => false;

    const b = await phone(server, BUDGET);
    await b.sync();
    await b.services.updateTransaction(theirs.id, { amount: -33 });
    await b.sync();
    await a.services.updateTransaction(edited.id, { amount: -11 });
    await a.services.deleteTransaction(deleted.id);

    for (const p of [a, b, a]) expect(await p.sync()).toMatchObject({ status: 'idle' });
    for (const p of [a, b]) {
      const amounts = new Map((await p.repo.list<Transaction>('transactions')).map((t) => [t.id, t.amount]));
      expect([edited, deleted, theirs].map((t) => amounts.get(t.id))).toEqual([-11, undefined, -33]);
    }
  });
});

describe('stop() ends a run', () => {
  /** A server whose answer to the first `what` comes when the test says so. */
  async function waiting(what: 'push' | 'pullSince') {
    const p = await phone(server, BUDGET);
    await p.services.seedBudget('Home', ['Rent']);
    await p.sync();
    const real = supabaseRemote(server.client, BUDGET);
    let answer = () => {};
    let asked: () => void = () => {};
    const isAsked = new Promise<void>((r) => (asked = r));
    let isFirst = true;
    const late = async (work: () => Promise<any>) => {
      if (!isFirst) return work();
      isFirst = false;
      const result = await work();
      asked();
      await new Promise<void>((r) => (answer = r));
      return result;
    };
    const remote: RemoteStore = { ...real, [what]: (...args: any[]) => late(() => (real as any)[what](...args)) };
    const engine = createSyncEngine({ db: p.db, repo: p.repo, remote, budgetId: BUDGET });
    return { p, engine, isAsked, answer: () => answer() };
  }
  const inside = async (p: Awaited<ReturnType<typeof phone>>) => ({
    rows: await contentOf((t) => p.repo.list(t)),
    outbox: await readOutbox(p.db, 1000),
    settings: await readSettings(p.db, 'sync.'),
  });

  test.each([['push'], ['pullSince']] as const)('while it waits for %s: at once, as offline, and what comes late is not written', async (what) => {
    const { p, engine, isAsked, answer } = await waiting(what);
    // Something to send, and something to fetch from another device.
    const other = await phone(server, BUDGET);
    await other.sync();
    await other.services.createAccount({ name: 'Theirs', type: 'cash', currency: 'IQD', startingBalance: 5 });
    await other.sync();
    await p.services.createAccount({ name: 'Mine', type: 'cash', currency: 'IQD', startingBalance: 5 });
    const run = engine.syncNow();
    await isAsked;
    const before = await inside(p);
    engine.stop();
    expect(await run).toMatchObject({ status: 'offline' });
    answer();
    await new Promise((r) => setTimeout(r, 50));
    expect(await inside(p)).toEqual(before);

    // The next one isn't kept waiting, and does all of it.
    expect(await engine.syncNow()).toMatchObject({ status: 'idle' });
    expect((await p.repo.list<Account>('accounts')).map((a) => a.name).sort()).toEqual(['Mine', 'Theirs']);
    expect(await readOutbox(p.db, 1)).toEqual([]);
  });

  test('the request itself is told', async () => {
    const seen: AbortSignal[] = [];
    const p = await phone(server, BUDGET);
    const silent = (...args: any[]) => (seen.push(args.at(-1)), new Promise<never>(() => {}));
    const remote: RemoteStore = { push: silent, pullSince: silent, ensureBudget: silent };
    const engine = createSyncEngine({ db: p.db, repo: p.repo, remote, budgetId: BUDGET });
    const run = engine.syncNow();
    while (!seen.length) await new Promise((r) => setTimeout(r, 1));
    engine.stop();
    expect(await run).toMatchObject({ status: 'offline' });
    expect(seen.map((s) => s.aborted)).toEqual([true]);
  });
});
