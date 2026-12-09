import Database from 'better-sqlite3';
import { drizzle } from 'drizzle-orm/better-sqlite3';
import { migrate } from 'drizzle-orm/better-sqlite3/migrator';
import {
  applyRemote,
  clearOutbox,
  createSqliteRepository,
  getSetting,
  readOutbox,
  setSetting,
} from '../../src/data/sqliteRepository';
import type { Account, Assignment, Category } from '../../src/domain/types';

const BUDGET = 'b1';
function setup() {
  const db = drizzle(new Database(':memory:'));
  migrate(db, { migrationsFolder: './drizzle' });
  return { db, repo: createSqliteRepository(db, BUDGET) };
}
const acct = { name: 'Cash', type: 'cash', currency: 'IQD', closed: false, sort: 0, icon: null } as const;

describe('sqliteRepository', () => {
  test('upsert sets updatedAt and outbox', async () => {
    const { db, repo } = setup();
    const a = await repo.upsert<Account>('accounts', { ...acct });
    expect(a.id).toMatch(/^[0-9a-f-]{36}$/);
    expect(a.budgetId).toBe(BUDGET);
    expect(a.deleted).toBe(false);
    expect(new Date(a.updatedAt).toISOString()).toBe(a.updatedAt);
    expect(await repo.get<Account>('accounts', a.id)).toEqual(a);
    await repo.upsert<Account>('accounts', { ...acct, id: a.id, name: 'Wallet' });
    const box = await readOutbox(db, 10);
    expect(box).toHaveLength(1);
    expect(box[0]).toMatchObject({ table: 'accounts', rowId: a.id });
    await clearOutbox(db, box);
    expect(await readOutbox(db, 10)).toEqual([]);
  });

  test('softDelete hides from list but keeps row', async () => {
    const { db, repo } = setup();
    const a = await repo.upsert<Account>('accounts', { ...acct });
    await repo.softDelete('accounts', a.id);
    expect(await repo.list<Account>('accounts')).toEqual([]);
    expect(await repo.get<Account>('accounts', a.id)).toBeNull();
    const raw = db.$client.prepare('select deleted from accounts where id=?').get(a.id);
    expect(raw).toEqual({ deleted: 1 });
  });

  test('assignment upsert by (category, month) replaces, not duplicates', async () => {
    const { repo } = setup();
    await repo.upsert<Assignment>('assignments', { categoryId: 'c', month: '2026-12', amountIqd: 5 });
    await repo.upsert<Assignment>('assignments', { categoryId: 'c', month: '2026-12', amountIqd: 9 });
    const rows = await repo.list<Assignment>('assignments', { categoryId: 'c' });
    expect(rows).toHaveLength(1);
    expect(rows[0].amountIqd).toBe(9);
  });

  test('transaction() rolls back on throw and notifies only on commit', async () => {
    const { repo } = setup();
    const seen: string[] = [];
    repo.onChange((t) => seen.push(t));
    await expect(
      repo.transaction(async (tx) => {
        await tx.upsert<Account>('accounts', { ...acct });
        throw new Error('boom');
      }),
    ).rejects.toThrow('boom');
    expect(await repo.list<Account>('accounts')).toEqual([]);
    expect(seen).toEqual([]);
    await repo.transaction(async (tx) => {
      await tx.upsert<Account>('accounts', { ...acct });
      await tx.upsert<Account>('accounts', { ...acct, name: 'B' });
    });
    expect(await repo.list<Account>('accounts')).toHaveLength(2);
    expect(seen).toEqual(['accounts']);
  });

  test('onChange unsubscribe, list filter, JSON target, settings', async () => {
    const { db, repo } = setup();
    const seen: string[] = [];
    const off = repo.onChange((t) => seen.push(t));
    const c = await repo.upsert<Category>('categories', {
      groupId: 'g', name: 'Rent', sort: 0, hidden: false, icon: null, color: null,
      systemKey: null, target: { type: 'monthly', amount: 500000 },
    });
    expect((await repo.get<Category>('categories', c.id))!.target).toEqual({ type: 'monthly', amount: 500000 });
    expect(await repo.list<Category>('categories', { hidden: true })).toEqual([]);
    expect(await repo.list<Category>('categories', { systemKey: null })).toHaveLength(1);
    off();
    await repo.softDelete('categories', c.id);
    expect(seen).toEqual(['categories']);
    expect(await getSetting(db, 'k')).toBeNull();
    await setSetting(db, 'k', 'v1');
    await setSetting(db, 'k', 'v2');
    expect(await getSetting(db, 'k')).toBe('v2');
  });

  test('upsert of a spread row advances updatedAt', async () => {
    const { repo } = setup();
    const a = await repo.upsert<Account>('accounts', { ...acct });
    const b = await repo.upsert<Account>('accounts', { ...a, name: 'X' });
    expect(b.updatedAt > a.updatedAt).toBe(true);
    expect(b.name).toBe('X');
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

  test('concurrent outer upsert queues behind an in-flight transaction', async () => {
    const { repo } = setup();
    const order: string[] = [];
    const tx = repo.transaction(async (t) => {
      await t.upsert<Account>('accounts', { ...acct, name: 'T' });
      await new Promise((r) => setTimeout(r, 20));
      order.push('tx-end');
    });
    await new Promise((r) => setTimeout(r, 5));
    const outer = repo.upsert<Account>('accounts', { ...acct, name: 'O' }).then(() => order.push('outer'));
    await Promise.all([tx, outer]);
    expect(order).toEqual(['tx-end', 'outer']);
    expect((await repo.list<Account>('accounts')).map((a) => a.name).sort()).toEqual(['O', 'T']);
  });

  test('two concurrent transactions serialize', async () => {
    const { repo } = setup();
    const order: string[] = [];
    const run = (n: string) =>
      repo.transaction(async (t) => {
        order.push(n + '-start');
        await t.upsert<Account>('accounts', { ...acct, name: n });
        await new Promise((r) => setTimeout(r, 10));
        order.push(n + '-end');
      });
    await Promise.all([run('a'), run('b')]);
    expect(order).toEqual(['a-start', 'a-end', 'b-start', 'b-end']);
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
