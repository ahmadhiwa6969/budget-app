import { and, eq, inArray, isNull, sql } from 'drizzle-orm';
import type { BaseSQLiteDatabase } from 'drizzle-orm/sqlite-core';
import { uuidv7 } from 'uuidv7';
import type { Outbox } from '../domain/types';
import { isoMs, type Repository, type TableName, type UpsertInput } from './repository';
import { outbox, settings, tables } from './schema';

// Driver-agnostic: works with better-sqlite3 (sync) and expo-sqlite (async). Every drizzle
// call is awaited (drizzle query builders are thenable on both), and transactions use explicit
// BEGIN/COMMIT/ROLLBACK because better-sqlite3's db.transaction() cannot take an async callback.
export type Db = BaseSQLiteDatabase<'sync' | 'async', any, any>;

type Lock = { last: Promise<unknown> };
const pathLocks = new Map<string, Lock>();
const clientLocks = new WeakMap<object, Lock>();

/**
 * The lock of the connection under this db. expo-sqlite gives every open of a path a new object over one shared
 * connection, and a transaction belongs to the connection: the app and the widget's save task, which each open the
 * database, must take turns.
 */
function lockOf(db: Db): Lock {
  const client = (db as { $client?: { databasePath?: unknown } }).$client;
  const path = client?.databasePath;
  if (typeof path === 'string') {
    let lock = pathLocks.get(path);
    if (!lock) pathLocks.set(path, (lock = { last: Promise.resolve() }));
    return lock;
  }
  const key = client ?? db;
  let lock = clientLocks.get(key);
  if (!lock) clientLocks.set(key, (lock = { last: Promise.resolve() }));
  return lock;
}

/** Per-database state: one listener set, one monotonic clock (shared by all repos on the db). */
type DbState = {
  listeners: Set<(t: TableName) => void>;
  lastStamp: number;
};
const states = new WeakMap<object, DbState>();
function stateOf(db: Db): DbState {
  let s = states.get(db);
  if (!s) states.set(db, (s = { listeners: new Set(), lastStamp: 0 }));
  return s;
}

/**
 * ISO timestamp, strictly increasing per db so a re-edit within the same ms is still "newer", and
 * past `stored` (the row's current updatedAt) so an edit beats a row stamped by a clock that runs ahead.
 */
function stamp(s: DbState, stored?: string | null): string {
  s.lastStamp = Math.max(Date.now(), s.lastStamp + 1, isoMs(stored) + 1);
  return new Date(s.lastStamp).toISOString();
}

/** Run fn exclusively (serialized with all other transactions/helpers on this db's connection), no BEGIN. */
export function exclusive<R>(db: Db, fn: () => Promise<R>): Promise<R> {
  const lock = lockOf(db);
  const next = lock.last.then(fn, fn);
  lock.last = next.catch(() => undefined);
  return next;
}

/** Calls every listener. One that throws must not make a committed write look failed, or keep the others from hearing. */
export function notifyEach<A extends unknown[]>(listeners: Set<(...args: A) => void>, ...args: A): void {
  for (const cb of [...listeners]) {
    try {
      cb(...args);
    } catch {
      console.warn('A change listener failed.'); // not the error: it could carry a captured message
    }
  }
}

/** Exclusive BEGIN..COMMIT; `touched` tables are notified after commit. */
export function runTx<R>(db: Db, fn: (touched: Set<TableName>) => Promise<R>): Promise<R> {
  const s = stateOf(db);
  const d = db as any;
  return exclusive(db, async () => {
    const touched = new Set<TableName>();
    await d.run(sql.raw('BEGIN'));
    let result: R;
    try {
      result = await fn(touched);
      await d.run(sql.raw('COMMIT'));
    } catch (e) {
      try {
        await d.run(sql.raw('ROLLBACK'));
      } catch {
        /* best effort */
      }
      throw e;
    }
    for (const t of touched) notifyEach(s.listeners, t);
    return result;
  });
}

const enqueue = (d: any, table: TableName, rowId: string, updatedAt: string) =>
  d
    .insert(outbox)
    .values({ tableName: table, rowId, updatedAt })
    .onConflictDoUpdate({ target: [outbox.tableName, outbox.rowId], set: { updatedAt } });

/** Ids per `existingIds` query. */
const EXISTING_IDS_CHUNK = 500;

export function createSqliteRepository(db: Db, budgetId: string): Repository {
  const outer = makeRepo(db, budgetId, null);
  return outer;
}

function makeRepo(db: Db, budgetId: string, touched: Set<TableName> | null): Repository {
  const d = db as any;
  const s = stateOf(db);
  const tbl = (t: TableName): any => tables[t];

  /** The row's stored updatedAt (deleted rows included), or null. Call only inside a transaction. */
  const storedStamp = async (t: any, id: string): Promise<string | null> =>
    (await d.select({ updatedAt: t.updatedAt }).from(t).where(eq(t.id, id)).limit(1))[0]?.updatedAt ?? null;

  /** One row's upsert; the caller holds the transaction and marks the table touched. */
  async function write(table: TableName, row: UpsertInput<unknown>): Promise<unknown> {
    const t = tbl(table);
    const input = row as Record<string, any>;
    let id: string = input.id ?? uuidv7();
    if (table === 'budgets') id = budgetId;
    if (table === 'assignments') {
      // One live row per (category, month): reuse its id so the write replaces it.
      const existing = await d
        .select({ id: t.id })
        .from(t)
        .where(and(eq(t.categoryId, input.categoryId), eq(t.month, input.month), eq(t.deleted, false)))
        .limit(1);
      if (existing[0]) id = existing[0].id;
    }
    const updatedAt = stamp(s, await storedStamp(t, id));
    const values = { ...input, id, budgetId, updatedAt, deleted: false };
    await d.insert(t).values(values).onConflictDoUpdate({ target: t.id, set: values });
    await enqueue(d, table, id, updatedAt);
    const saved = await d.select().from(t).where(eq(t.id, id)).limit(1);
    return saved[0];
  }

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

    async getIncludingDeleted<T>(table: TableName, id: string): Promise<T | null> {
      const t = tbl(table);
      const conds = [eq(t.id, id)];
      if (table !== 'budgets') conds.push(eq(t.budgetId, budgetId));
      const rows = await d
        .select()
        .from(t)
        .where(and(...conds))
        .limit(1);
      return (rows[0] as T) ?? null;
    },

    async existingIds(table: TableName, ids: string[]): Promise<Set<string>> {
      const t = tbl(table);
      const found = new Set<string>();
      // Chunked to stay well under SQLite's bound-parameter limit.
      for (let i = 0; i < ids.length; i += EXISTING_IDS_CHUNK) {
        const conds = [inArray(t.id, ids.slice(i, i + EXISTING_IDS_CHUNK))];
        if (table !== 'budgets') conds.push(eq(t.budgetId, budgetId));
        for (const r of await d.select({ id: t.id }).from(t).where(and(...conds))) found.add(r.id);
      }
      return found;
    },

    async upsert<T>(table: TableName, row: UpsertInput<T>): Promise<T> {
      return repo.transaction(async (tx) => {
        const saved = await write(table, row);
        (tx as any)._touch(table);
        return saved as T;
      });
    },

    async upsertMany<T>(table: TableName, rows: UpsertInput<T>[]): Promise<T[]> {
      if (rows.length === 0) return [];
      return repo.transaction(async (tx) => {
        const out: T[] = [];
        for (const row of rows) out.push((await write(table, row)) as T);
        (tx as any)._touch(table);
        return out;
      });
    },

    async softDelete(table: TableName, id: string): Promise<void> {
      await repo.transaction(async (tx) => {
        const t = tbl(table);
        const updatedAt = stamp(s, await storedStamp(t, id));
        await d.update(t).set({ deleted: true, updatedAt }).where(eq(t.id, id));
        await enqueue(d, table, id, updatedAt);
        (tx as any)._touch(table);
      });
    },

    /**
     * Runs fn atomically; concurrent writes/transactions on the same db queue behind it.
     * Inside fn, use ONLY the provided tx repository. Calling the outer repository, or the
     * helpers (getSetting/setSetting/readOutbox/clearOutbox/applyRemote), from inside fn would
     * wait on the lock the transaction itself holds and never complete.
     */
    async transaction<R>(fn: (r: Repository) => Promise<R>): Promise<R> {
      if (touched) return fn(repo); // tx repo: join the open transaction
      return runTx(db, (t) => fn(makeRepo(db, budgetId, t)));
    },

    onChange(cb) {
      s.listeners.add(cb);
      return () => {
        s.listeners.delete(cb);
      };
    },
  };
  (repo as any)._touch = (t: TableName) => touched?.add(t);
  return repo;
}

// ---- sync write path ----

/**
 * Apply rows pulled from the server verbatim (incl. updatedAt and deleted). Does not enqueue
 * the outbox (except to push a locally-winning assignment collision), and notifies onChange
 * once per table after commit.
 */
export async function applyRemote(
  db: Db,
  table: TableName,
  rows: Record<string, any>[],
  opts: {
    /**
     * Decides per row, inside the same transaction, against the current local row (incl.
     * deleted; null if absent). Rows it rejects are skipped. Used by sync for last-write-wins
     * without a read-then-write race against local edits.
     */
    accept?: (local: Record<string, any> | null, remote: Record<string, any>) => boolean;
  } = {},
): Promise<void> {
  const d = db as any;
  const t: any = tables[table];
  const s = stateOf(db);
  await runTx(db, async (touched) => {
    let wrote = false;
    for (const row of rows) {
      if (opts.accept) {
        const local = (await d.select().from(t).where(eq(t.id, row.id)).limit(1))[0] ?? null;
        if (!opts.accept(local, row)) continue;
      }
      wrote = true;
      let values = row;
      if (table === 'assignments' && !row.deleted) {
        const clash = await d
          .select()
          .from(t)
          .where(
            and(
              eq(t.budgetId, row.budgetId),
              eq(t.categoryId, row.categoryId),
              eq(t.month, row.month),
              eq(t.deleted, false),
            ),
          );
        const local = clash.find((c: any) => c.id !== row.id);
        if (local) {
          if (row.updatedAt >= local.updatedAt) {
            // remote wins: soft-delete local loser, no outbox
            await d
              .update(t)
              .set({ deleted: true, updatedAt: stamp(s) })
              .where(eq(t.id, local.id));
          } else {
            // local wins: store remote row as deleted and push that deletion
            const updatedAt = stamp(s);
            values = { ...row, deleted: true, updatedAt };
            await enqueue(d, table, row.id, updatedAt);
          }
        }
      }
      await d.insert(t).values(values).onConflictDoUpdate({ target: t.id, set: values });
    }
    if (wrote) touched.add(table);
  });
}

// ---- local-only helpers (settings, outbox); queue behind the per-db lock ----
// Do not call these from inside a transaction() callback (they would wait on the transaction itself).

export function getSetting(db: Db, key: string): Promise<string | null> {
  return exclusive(db, async () => {
    const rows = await (db as any).select().from(settings).where(eq(settings.key, key)).limit(1);
    return rows[0]?.value ?? null;
  });
}

export function setSetting(db: Db, key: string, value: string): Promise<void> {
  return exclusive(db, async () => {
    await (db as any)
      .insert(settings)
      .values({ key, value })
      .onConflictDoUpdate({ target: settings.key, set: { value } });
  });
}

/** Deletes every setting whose key starts with `prefix`. */
export function clearSettings(db: Db, prefix: string): Promise<void> {
  return exclusive(db, async () => {
    await (db as any).delete(settings).where(sql`substr(${settings.key}, 1, ${prefix.length}) = ${prefix}`);
  });
}

/** Rows by id as stored locally, including soft-deleted ones (repo.get hides those). */
export function readRows(
  db: Db,
  table: TableName,
  ids: string[],
): Promise<Record<string, any>[]> {
  if (!ids.length) return Promise.resolve([]);
  const t: any = tables[table];
  return exclusive(db, async () => await (db as any).select().from(t).where(inArray(t.id, ids)));
}

export function readOutbox(db: Db, limit: number): Promise<Outbox[]> {
  return exclusive(db, async () => {
    const rows = await (db as any).select().from(outbox).limit(limit);
    return rows.map((r: any) => ({ table: r.tableName, rowId: r.rowId, updatedAt: r.updatedAt }));
  });
}

/** Removes only entries whose stored updatedAt equals the pushed version (newer edits stay queued). */
export function clearOutbox(
  db: Db,
  items: { table: string; rowId: string; updatedAt: string }[],
): Promise<void> {
  return runTx(db, async () => {
    for (const { table, rowId, updatedAt } of items) {
      await (db as any)
        .delete(outbox)
        .where(
          and(
            eq(outbox.tableName, table),
            eq(outbox.rowId, rowId),
            eq(outbox.updatedAt, updatedAt),
          ),
        );
    }
  });
}
