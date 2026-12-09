import { and, eq, isNull, sql } from 'drizzle-orm';
import type { BaseSQLiteDatabase } from 'drizzle-orm/sqlite-core';
import { uuidv7 } from 'uuidv7';
import type { Outbox } from '../domain/types';
import type { Repository, TableName, UpsertInput } from './repository';
import { outbox, settings, tables } from './schema';

// Driver-agnostic: works with better-sqlite3 (sync) and expo-sqlite (async). Every drizzle
// call is awaited (drizzle query builders are thenable on both), and transactions use explicit
// BEGIN/COMMIT/ROLLBACK because better-sqlite3's db.transaction() cannot take an async callback.
type Db = BaseSQLiteDatabase<'sync' | 'async', any, any>;

type Shared = {
  db: Db;
  budgetId: string;
  listeners: Set<(t: TableName) => void>;
  lock: Promise<unknown>;
};

export function createSqliteRepository(db: Db, budgetId: string): Repository {
  const shared: Shared = { db, budgetId, listeners: new Set(), lock: Promise.resolve() };
  return makeRepo(shared, null);
}

function makeRepo(s: Shared, pending: Set<TableName> | null): Repository {
  const { db, budgetId } = s;
  const d = db as any;
  const tbl = (t: TableName): any => tables[t];

  const notify = (touched: Set<TableName>) => {
    for (const t of touched) for (const cb of [...s.listeners]) cb(t);
  };

  const repo: Repository = {
    async list<T>(table: TableName, where?: Partial<T>): Promise<T[]> {
      const t = tbl(table);
      const conds = [eq(t.deleted, false)];
      if (table !== 'budgets') conds.push(eq(t.budgetId, budgetId));
      for (const [k, v] of Object.entries(where ?? {})) {
        if (v === undefined) continue;
        conds.push(v === null ? isNull(t[k]) : eq(t[k], v));
      }
      return (await d.select().from(t).where(and(...conds))) as T[];
    },

    async get<T>(table: TableName, id: string): Promise<T | null> {
      const t = tbl(table);
      const rows = await d
        .select()
        .from(t)
        .where(and(eq(t.id, id), eq(t.deleted, false)))
        .limit(1);
      return (rows[0] as T) ?? null;
    },

    async upsert<T>(table: TableName, row: UpsertInput<T>): Promise<T> {
      return repo.transaction(async (tx) => {
        const t = tbl(table);
        const input = row as Record<string, any>;
        let id: string = input.id ?? uuidv7();
        if (table === 'budgets') id = budgetId;
        if (table === 'assignments') {
          // One live row per (category, month): reuse its id so the write replaces it.
          const existing = await d
            .select({ id: t.id })
            .from(t)
            .where(
              and(eq(t.categoryId, input.categoryId), eq(t.month, input.month), eq(t.deleted, false)),
            )
            .limit(1);
          if (existing[0]) id = existing[0].id;
        }
        const values = {
          ...input,
          id,
          budgetId,
          updatedAt: input.updatedAt ?? new Date().toISOString(),
          deleted: false,
        };
        await d.insert(t).values(values).onConflictDoUpdate({ target: t.id, set: values });
        await d
          .insert(outbox)
          .values({ tableName: table, rowId: id })
          .onConflictDoNothing();
        (tx as any)._touch(table);
        const saved = await d.select().from(t).where(eq(t.id, id)).limit(1);
        return saved[0] as T;
      });
    },

    async softDelete(table: TableName, id: string): Promise<void> {
      await repo.transaction(async (tx) => {
        const t = tbl(table);
        await d
          .update(t)
          .set({ deleted: true, updatedAt: new Date().toISOString() })
          .where(eq(t.id, id));
        await d.insert(outbox).values({ tableName: table, rowId: id }).onConflictDoNothing();
        (tx as any)._touch(table);
      });
    },

    async transaction<R>(fn: (r: Repository) => Promise<R>): Promise<R> {
      if (pending) return fn(repo); // already inside a transaction: join it
      const run = async (): Promise<R> => {
        const touched = new Set<TableName>();
        const txRepo = makeRepo(s, touched);
        await d.run(sql.raw('BEGIN'));
        let result: R;
        try {
          result = await fn(txRepo);
        } catch (e) {
          await d.run(sql.raw('ROLLBACK'));
          throw e;
        }
        await d.run(sql.raw('COMMIT'));
        notify(touched);
        return result;
      };
      // Serialize top-level transactions on the single connection.
      const next = s.lock.then(run, run);
      s.lock = next.catch(() => undefined);
      return next;
    },

    onChange(cb) {
      s.listeners.add(cb);
      return () => {
        s.listeners.delete(cb);
      };
    },
  };
  (repo as any)._touch = (t: TableName) => pending?.add(t);
  return repo;
}

// ---- local-only helpers (settings, outbox) ----

export async function getSetting(db: Db, key: string): Promise<string | null> {
  const rows = await (db as any).select().from(settings).where(eq(settings.key, key)).limit(1);
  return rows[0]?.value ?? null;
}

export async function setSetting(db: Db, key: string, value: string): Promise<void> {
  await (db as any)
    .insert(settings)
    .values({ key, value })
    .onConflictDoUpdate({ target: settings.key, set: { value } });
}

export async function readOutbox(db: Db, limit: number): Promise<Outbox[]> {
  const rows = await (db as any).select().from(outbox).limit(limit);
  return rows.map((r: any) => ({ table: r.tableName, rowId: r.rowId }));
}

export async function clearOutbox(db: Db, ids: { table: string; rowId: string }[]): Promise<void> {
  for (const { table, rowId } of ids) {
    await (db as any)
      .delete(outbox)
      .where(and(eq(outbox.tableName, table), eq(outbox.rowId, rowId)));
  }
}
