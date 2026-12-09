import Database from 'better-sqlite3';
import { drizzle } from 'drizzle-orm/better-sqlite3';
import { migrate } from 'drizzle-orm/better-sqlite3/migrator';
import {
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
    expect(await readOutbox(db, 10)).toEqual([{ table: 'accounts', rowId: a.id }]);
    await clearOutbox(db, [{ table: 'accounts', rowId: a.id }]);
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
});
