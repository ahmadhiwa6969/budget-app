import Database from 'better-sqlite3';
import { drizzle } from 'drizzle-orm/better-sqlite3';
import { migrate } from 'drizzle-orm/better-sqlite3/migrator';
import {
  applyRemote,
  clearOutbox,
  createSqliteRepository,
  getSetting,
  readOutbox,
  readRows,
  setSetting,
} from '../../src/data/sqliteRepository';
import type { Account, Assignment } from '../../src/domain/types';
import { CONTRACT_BUDGET, describeRepositoryContract } from '../support/repositoryContract';

const BUDGET = CONTRACT_BUDGET;
function setup() {
  const db = drizzle(new Database(':memory:'));
  migrate(db, { migrationsFolder: './drizzle' });
  return { db, repo: createSqliteRepository(db, BUDGET) };
}
const acct = { name: 'Cash', type: 'cash', currency: 'IQD', closed: false, sort: 0, icon: null } as const;

describeRepositoryContract('sqliteRepository', () => setup().repo);

describe('sqliteRepository', () => {
  test('upsert enqueues the outbox once per row', async () => {
    const { db, repo } = setup();
    const a = await repo.upsert<Account>('accounts', { ...acct });
    await repo.upsert<Account>('accounts', { ...acct, id: a.id, name: 'Wallet' });
    const box = await readOutbox(db, 10);
    expect(box).toHaveLength(1);
    expect(box[0]).toMatchObject({ table: 'accounts', rowId: a.id });
    await clearOutbox(db, box);
    expect(await readOutbox(db, 10)).toEqual([]);
  });

  test('many rows at once: each is in the outbox once, with the time it is stored with, and a few statements do it', async () => {
    const statements: string[] = [];
    const db = drizzle(new Database(':memory:'), { logger: { logQuery: (q) => statements.push(q) } });
    migrate(db, { migrationsFolder: './drizzle' });
    const repo = createSqliteRepository(db, BUDGET);
    const ahead = '2999-01-01T00:00:00.000Z'; // of a device whose clock runs ahead
    await applyRemote(db, 'accounts', [{ id: 'r1', budgetId: BUDGET, updatedAt: ahead, deleted: false, ...acct }]);
    const check = async () => {
      const stored = await readRows(db, 'accounts', rows.map((r) => r.id));
      const box = await readOutbox(db, 1000);
      expect(box.map((e) => [e.rowId, e.updatedAt]).sort()).toEqual(stored.map((r) => [r.id, r.updatedAt]).sort());
      expect(box).toHaveLength(501);
      expect(stored.find((r) => r.id === 'r1')!.updatedAt > ahead).toBe(true);
    };
    statements.length = 0;
    const rows = await repo.upsertMany<Account>('accounts', [{ ...acct, id: 'r1' }, ...Array.from({ length: 500 }, (_, sort) => ({ ...acct, sort }))]);
    expect(statements.length).toBeLessThan(12);
    await check();
    statements.length = 0;
    await repo.softDeleteMany('accounts', rows.map((r) => r.id));
    expect(statements.length).toBeLessThan(12);
    await check();
    expect(await repo.list('accounts')).toEqual([]);
  });

  test('a change listener that throws never makes a stored write look failed, and the others still run', async () => {
    const { repo } = setup();
    const warn = jest.spyOn(console, 'warn').mockImplementation(() => {});
    const seen = jest.fn();
    repo.onChange(() => {
      throw new Error('listener');
    });
    repo.onChange(seen);
    const a = await repo.upsert<Account>('accounts', { ...acct });
    expect(await repo.get('accounts', a.id)).toEqual(a);
    expect(seen.mock.calls).toEqual([['accounts']]);
    expect(warn.mock.calls).toEqual([['A change listener failed.']]);
    warn.mockRestore();
  });

  test('softDelete keeps the row, marked deleted', async () => {
    const { db, repo } = setup();
    const a = await repo.upsert<Account>('accounts', { ...acct });
    await repo.softDelete('accounts', a.id);
    const raw = db.$client.prepare('select deleted from accounts where id=?').get(a.id);
    expect(raw).toEqual({ deleted: 1 });
  });

  test('settings', async () => {
    const { db } = setup();
    expect(await getSetting(db, 'k')).toBeNull();
    await setSetting(db, 'k', 'v1');
    await setSetting(db, 'k', 'v2');
    expect(await getSetting(db, 'k')).toBe('v2');
  });

  test('clearOutbox keeps entries edited after read', async () => {
    const { db, repo } = setup();
    const a = await repo.upsert<Account>('accounts', { ...acct });
    const box = await readOutbox(db, 10);
    await repo.upsert<Account>('accounts', { ...a, name: 'Y' });
    await clearOutbox(db, box);
    const left = await readOutbox(db, 10);
    expect(left).toHaveLength(1);
    expect(left[0].updatedAt).not.toBe(box[0].updatedAt);
  });

  test('applyRemote writes verbatim, no outbox, applies deletes, notifies', async () => {
    const { db, repo } = setup();
    const seen: string[] = [];
    repo.onChange((t) => seen.push(t));
    const row = { id: 'r1', budgetId: BUDGET, updatedAt: '2020-01-01T00:00:00.000Z', deleted: false, ...acct };
    await applyRemote(db, 'accounts', [row]);
    expect(await readOutbox(db, 10)).toEqual([]);
    expect(await repo.get<Account>('accounts', 'r1')).toEqual(row);
    await applyRemote(db, 'accounts', [{ ...row, updatedAt: '2020-01-02T00:00:00.000Z', deleted: true }]);
    expect(await repo.get<Account>('accounts', 'r1')).toBeNull();
    expect(db.$client.prepare('select updated_at u from accounts').get()).toEqual({ u: '2020-01-02T00:00:00.000Z' });
    expect(await readOutbox(db, 10)).toEqual([]);
    expect(seen).toEqual(['accounts', 'accounts']);
  });

  test('applyRemote resolves assignment (category, month) collisions by updatedAt', async () => {
    const { db, repo } = setup();
    const local = await repo.upsert<Assignment>('assignments', { categoryId: 'c', month: '2026-12', amountIqd: 1 });
    await clearOutbox(db, await readOutbox(db, 10));
    const mk = (id: string, updatedAt: string, amountIqd: number) => ({
      id, budgetId: BUDGET, updatedAt, deleted: false, categoryId: 'c', month: '2026-12', amountIqd,
    });
    // remote newer wins, no outbox
    await applyRemote(db, 'assignments', [mk('rem', '2999-01-01T00:00:00.000Z', 7)]);
    let rows = await repo.list<Assignment>('assignments');
    expect(rows.map((r) => r.id)).toEqual(['rem']);
    expect(await readOutbox(db, 10)).toEqual([]);
    expect(await repo.get('assignments', local.id)).toBeNull();
    // local newer wins: remote row stored deleted and enqueued
    await repo.upsert<Assignment>('assignments', { categoryId: 'c', month: '2026-12', amountIqd: 3 });
    await clearOutbox(db, await readOutbox(db, 10));
    await applyRemote(db, 'assignments', [mk('rem2', '2000-01-01T00:00:00.000Z', 99)]);
    rows = await repo.list<Assignment>('assignments');
    expect(rows).toHaveLength(1);
    expect(rows[0].amountIqd).toBe(3);
    expect(await readOutbox(db, 10)).toMatchObject([{ table: 'assignments', rowId: 'rem2' }]);
  });

  test('a local edit after a remote row stamped in the future still wins (monotonic per row)', async () => {
    const { db, repo } = setup();
    const future = new Date(Date.now() + 3_600_000).toISOString(); // another device's clock is 1 h ahead
    const row = { ...acct, id: 'a-skew', budgetId: BUDGET, updatedAt: future, deleted: false };
    await applyRemote(db, 'accounts', [row]);
    const edited = await repo.upsert<Account>('accounts', { ...acct, id: 'a-skew', name: 'Wallet' });
    expect(edited.updatedAt > future).toBe(true);
    expect((await readOutbox(db, 10))[0].updatedAt).toBe(edited.updatedAt);
    await applyRemote(db, 'accounts', [{ ...row, id: 'a-skew2' }]);
    await repo.softDelete('accounts', 'a-skew2');
    const [deleted] = await readRows(db, 'accounts', ['a-skew2']);
    expect(deleted.deleted).toBe(true);
    expect(deleted.updatedAt > future).toBe(true);
  });

  test('two repos on one db and helpers are serialized safely', async () => {
    const { db, repo } = setup();
    const repo2 = createSqliteRepository(db, BUDGET);
    await Promise.all([
      repo.transaction(async (tx) => {
        await tx.upsert<Account>('accounts', { ...acct, name: 'A' });
        await new Promise((r) => setTimeout(r, 10));
        await tx.upsert<Account>('accounts', { ...acct, name: 'A2' });
      }),
      repo2.upsert<Account>('accounts', { ...acct, name: 'B' }),
      setSetting(db, 'x', '1'),
      readOutbox(db, 10),
    ]);
    expect(await repo2.list<Account>('accounts')).toHaveLength(3);
    expect(await getSetting(db, 'x')).toBe('1');
  });
});
