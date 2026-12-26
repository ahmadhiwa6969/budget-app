import { and, type Column, eq, getTableColumns, getTableName, inArray, isNull, ne, or, sql } from 'drizzle-orm';
import type { BaseSQLiteDatabase } from 'drizzle-orm/sqlite-core';
import { uuidv7 } from 'uuidv7';
import type { BudgetSetting, Outbox } from '../domain/types';
import { ALL_TABLES, type ExistingOpts, isoMs, type Repository, type TableName, UNDONE_FLAG, type UpsertInput } from './repository';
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

async function enqueueMany(d: any, table: TableName, rows: { id: string; updatedAt: string }[]): Promise<void> {
  await d.run(sql`insert into ${outbox} (table_name, row_id, updated_at)
    select ${table}, json_extract(value, '$[0]'), json_extract(value, '$[1]') from json_each(${JSON.stringify(rows.map((r) => [r.id, r.updatedAt]))})
    where true on conflict (table_name, row_id) do update set updated_at = excluded.updated_at`);
}

/** Ids per query, to stay well under SQLite's limit of bound parameters. */
const EXISTING_IDS_CHUNK = 500;
/** Rows per statement of `putRows`. */
const PUT_CHUNK = 500;

const chunksOf = <T>(list: T[], size: number): T[][] =>
  Array.from({ length: Math.ceil(list.length / size) }, (_, i) => list.slice(i * size, (i + 1) * size));

/**
 * Inserts rows, or updates the ones that are there, writing the columns `keys`. Each statement gets its rows as one JSON value: with a
 * parameter per value, most of the time goes into making the SQL. The caller holds the transaction.
 */
async function putRows(d: any, table: any, keys: string[], rows: Record<string, unknown>[]): Promise<void> {
  const columns = keys.map((key) => [key, getTableColumns(table)[key]] as [string, Column]);
  const names = columns.map(([, c]) => `"${c.name}"`);
  const insert = sql.raw(`insert into "${getTableName(table)}" (${names}) select ${names.map((_, i) => `json_extract(value, '$[${i}]')`)} from json_each(`);
  const update = sql.raw(`) where true on conflict (id) do update set ${names.map((n) => `${n} = excluded.${n}`)}`);
  for (const chunk of chunksOf(rows, PUT_CHUNK)) {
    const values = chunk.map((row) => columns.map(([key, c]) => (row[key] == null ? null : c.mapToDriverValue(row[key]))));
    await d.run(sql`${insert}${JSON.stringify(values)}${update}`);
  }
}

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

  async function storedStamps(t: any, ids: string[]): Promise<Map<string, string>> {
    const found = new Map<string, string>();
    for (const chunk of chunksOf(ids, EXISTING_IDS_CHUNK))
      for (const r of await d.select({ id: t.id, updatedAt: t.updatedAt }).from(t).where(inArray(t.id, chunk))) found.set(r.id, r.updatedAt);
    return found;
  }

  /** write() for several rows, with a few statements for all of them instead of four for each. */
  async function writeMany(table: TableName, rows: UpsertInput<unknown>[]): Promise<unknown[]> {
    const given = rows.map((row) => Object.keys(row).filter((k) => (row as Record<string, unknown>)[k] !== undefined && k !== 'id').sort());
    // These find their id in the table, and rows with other columns than the next need a statement of their own.
    if (table === 'budgets' || table === 'assignments' || given.some((keys) => keys.join() !== given[0].join())) {
      const out: unknown[] = [];
      for (const row of rows) out.push(await write(table, row));
      return out;
    }
    const t = tbl(table);
    const stored = await storedStamps(t, rows.flatMap((row) => row.id ?? []));
    const values = rows.map((row) => {
      const id = row.id ?? uuidv7();
      return { ...row, id, budgetId, updatedAt: stamp(s, stored.get(id)), deleted: false };
    });
    const meta = ['id', 'budgetId', 'updatedAt', 'deleted'];
    await putRows(d, t, [...meta, ...given[0].filter((k) => !meta.includes(k) && k in getTableColumns(t))], values);
    await enqueueMany(d, table, values);
    const saved = new Map<string, unknown>();
    for (const chunk of chunksOf(values.map((v) => v.id), EXISTING_IDS_CHUNK))
      for (const r of await d.select().from(t).where(inArray(t.id, chunk))) saved.set(r.id, r);
    return values.map((v) => saved.get(v.id));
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

    async listIn<T>(table: TableName, column: keyof T & string, values: string[]): Promise<T[]> {
      const t = tbl(table);
      const conds = [eq(t.deleted, false)];
      if (table !== 'budgets') conds.push(eq(t.budgetId, budgetId));
      const found: T[] = [];
      for (const chunk of chunksOf([...new Set(values)], EXISTING_IDS_CHUNK))
        found.push(...((await d.select().from(t).where(and(...conds, inArray(t[column], chunk)))) as T[]));
      return found;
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

    async existingIds(table: TableName, ids: string[], opts?: ExistingOpts): Promise<Set<string>> {
      const t = tbl(table);
      const found = new Set<string>();
      // Chunked to stay well under SQLite's bound-parameter limit.
      for (let i = 0; i < ids.length; i += EXISTING_IDS_CHUNK) {
        const conds = [inArray(t.id, ids.slice(i, i + EXISTING_IDS_CHUNK))];
        if (table !== 'budgets') conds.push(eq(t.budgetId, budgetId));
        if (opts?.butUndone) conds.push(or(eq(t.deleted, false), isNull(t.flag), ne(t.flag, UNDONE_FLAG))!);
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
        const out = (await writeMany(table, rows)) as T[];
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

    async softDeleteMany(table: TableName, ids: string[]): Promise<void> {
      if (ids.length === 0) return;
      await repo.transaction(async (tx) => {
        const t = tbl(table);
        const stored = await storedStamps(t, ids);
        // One time for all of them, past every one that is stored.
        const updatedAt = stamp(s, new Date(Math.max(0, ...[...stored.values()].map(isoMs))).toISOString());
        for (const chunk of chunksOf(ids, EXISTING_IDS_CHUNK)) await d.update(t).set({ deleted: true, updatedAt }).where(inArray(t.id, chunk));
        await enqueueMany(d, table, ids.map((id) => ({ id, updatedAt })));
        (tx as any)._touch(table);
      });
    },

    async updateMany<T>(table: TableName, ids: string[], values: Partial<T>): Promise<void> {
      if (ids.length === 0) return;
      await repo.transaction(async (tx) => {
        const t = tbl(table);
        const live: string[] = [];
        for (const chunk of chunksOf(ids, EXISTING_IDS_CHUNK))
          for (const r of await d.select({ id: t.id }).from(t).where(and(inArray(t.id, chunk), eq(t.deleted, false)))) live.push(r.id);
        // One time for all of them, past every one that is stored.
        const updatedAt = stamp(s, new Date(Math.max(0, ...[...(await storedStamps(t, live)).values()].map(isoMs))).toISOString());
        for (const chunk of chunksOf(live, EXISTING_IDS_CHUNK)) await d.update(t).set({ ...values, updatedAt }).where(inArray(t.id, chunk));
        await enqueueMany(d, table, live.map((id) => ({ id, updatedAt })));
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

// ---- replacing the whole budget (restore) ----

export type BudgetRows = Record<TableName, Record<string, any>[]>;

/** The time that the last restore gave its rows, until all of them are uploaded. */
const RESTORE_KEY = 'sync.restore';

/**
 * Makes the budget's live rows exactly those that `decide` returns, in one transaction, and puts every row in the outbox.
 * `decide` gets all rows as they are inside the transaction, deleted ones too, and cancels by throwing. All rows, also the
 * ones that stay deleted, get one new time after every time that is stored, so that they win on the server and on every
 * device. Transactions that were live and are not in `rows` get UNDONE_FLAG, and so do the deleted ones that `undone` names. `also`
 * runs in the same transaction, after the rows are written. Any failure leaves everything as it was.
 */
export async function replaceBudgetRows(
  db: Db,
  budgetId: string,
  decide: (stored: BudgetRows) => { rows: BudgetRows; undone: string[] },
  also: () => Promise<void>,
): Promise<void> {
  const d = db as any;
  const s = stateOf(db);
  const mine = (t: TableName) => (t === 'budgets' ? eq(tables[t].id, budgetId) : eq((tables[t] as any).budgetId, budgetId));
  try {
    await runTx(db, async (touched) => {
      const stored = {} as BudgetRows;
      let last = 0;
      for (const t of ALL_TABLES) {
        stored[t] = await d.select().from(tables[t]).where(mine(t));
        for (const r of stored[t]) last = Math.max(last, isoMs(r.updatedAt));
      }
      const { rows, undone } = decide(stored);
      const updatedAt = stamp(s, new Date(last).toISOString());

      for (const t of ALL_TABLES) {
        const table: any = tables[t];
        // First everything is deleted, so no new row meets an old one in the index of the assignments.
        // The flag sees the old value of `deleted`.
        const undo = t === 'transactions' && { flag: sql`case when ${table.deleted} then ${table.flag} else ${UNDONE_FLAG} end` };
        await d.update(table).set({ deleted: true, updatedAt, ...undo }).where(mine(t));
        const meta = { updatedAt, deleted: false, ...(t !== 'budgets' && { budgetId }) };
        await putRows(d, table, Object.keys(getTableColumns(table)), rows[t].map((r) => ({ ...r, ...meta })));
        touched.add(t);
      }
      for (let i = 0; i < undone.length; i += EXISTING_IDS_CHUNK)
        await d
          .update(tables.transactions)
          .set({ flag: UNDONE_FLAG })
          .where(and(mine('transactions'), eq(tables.transactions.deleted, true), inArray(tables.transactions.id, undone.slice(i, i + EXISTING_IDS_CHUNK))));

      await d.delete(outbox);
      for (const t of ALL_TABLES)
        await d.run(sql`insert into ${outbox} (table_name, row_id, updated_at) select ${t}, id, updated_at from ${tables[t]} where ${mine(t)}`);
      await d.insert(settings).values({ key: RESTORE_KEY, value: updatedAt }).onConflictDoUpdate({ target: settings.key, set: { value: updatedAt } });
      await also();
    });
  } catch (e) {
    // Lists read without the lock, so a view may hold rows that were undone.
    for (const t of ALL_TABLES) notifyEach(s.listeners, t);
    throw e;
  }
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

/** Every setting whose key starts with `prefix`, by the rest of its key. */
export function readSettings(db: Db, prefix: string): Promise<Map<string, string>> {
  return exclusive(db, async () => {
    const rows: { key: string; value: string }[] = await (db as any).select().from(settings).where(sql`substr(${settings.key}, 1, ${prefix.length}) = ${prefix}`);
    return new Map(rows.map((r) => [r.key.slice(prefix.length), r.value]));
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

/** The synced settings of the budget whose key starts with `prefix`, including soft-deleted ones. */
export function readBudgetSettings(db: Db, budgetId: string, prefix: string): Promise<BudgetSetting[]> {
  const t = tables.budget_settings;
  return exclusive(
    db,
    async () => await (db as any).select().from(t).where(and(eq(t.budgetId, budgetId), sql`substr(${t.key}, 1, ${prefix.length}) = ${prefix}`)),
  );
}

const firstOfOutbox = async (db: Db, limit: number): Promise<Outbox[]> =>
  (await (db as any).select().from(outbox).limit(limit)).map((r: any) => ({ table: r.tableName, rowId: r.rowId, updatedAt: r.updatedAt }));

export function readOutbox(db: Db, limit: number): Promise<Outbox[]> {
  return exclusive(db, () => firstOfOutbox(db, limit));
}

/** One value per restore until its upload is complete, else null. The caller holds the lock. */
const pendingRestore = async (db: Db): Promise<string | null> =>
  (await (db as any).select().from(settings).where(eq(settings.key, RESTORE_KEY)).limit(1))[0]?.value ?? null;

/** Whether rows of a restore still wait to be uploaded. */
export const isRestoreWaiting = (db: Db): Promise<boolean> => exclusive(db, async () => (await pendingRestore(db)) !== null);

/**
 * What waits to be uploaded: normally the first `limit` entries. After a restore it is the whole outbox, in the stages in which
 * it must go out: rows, then deletions, then schedules. Cut off
 * anywhere, that leaves too many rows on the server for a while but never empties it, and no other device gets a schedule before it
 * can know what became of the payments. A deleted assignment goes with the row that takes its place, which the server refuses
 * otherwise. An empty outbox ends the wait for the restore.
 */
export function readUpload(db: Db, limit: number): Promise<{ restore: string; stages: Outbox[][] } | { restore: null; batch: Outbox[] }> {
  return exclusive(db, async () => {
    const d = db as any;
    const restore = await pendingRestore(db);
    if (restore === null) return { restore, batch: await firstOfOutbox(db, limit) };
    const replaced: Outbox[] = [];
    const [live, deletions, schedules]: Outbox[][] = [[], [], []];
    for (const table of ALL_TABLES) {
      const t: any = tables[table];
      const isAssignment = table === 'assignments';
      const rows: { rowId: string; updatedAt: string; deleted: boolean | null; place?: string }[] = await d
        .select({ rowId: outbox.rowId, updatedAt: outbox.updatedAt, deleted: t.deleted, ...(isAssignment && { place: sql`${t.categoryId} || '|' || ${t.month}` }) })
        .from(outbox)
        .leftJoin(t, eq(t.id, outbox.rowId))
        .where(eq(outbox.tableName, table));
      const taken = new Set(isAssignment ? rows.filter((r) => !r.deleted).map((r) => r.place) : []);
      for (const { rowId, updatedAt, deleted, place } of rows) {
        const stage = table === 'scheduled_transactions' ? schedules : !deleted ? live : place && taken.has(place) ? replaced : deletions;
        stage.push({ table, rowId, updatedAt });
      }
    }
    const stages = [[...replaced, ...live], deletions, schedules];
    if (stages.some((s) => s.length)) return { restore, stages };
    await d.delete(settings).where(eq(settings.key, RESTORE_KEY));
    return { restore: null, batch: [] };
  });
}

/** Rows to push, and which restore is waiting at that moment: when it is another one than before, they are not to be sent. */
export function readRowsToPush(db: Db, table: TableName, ids: string[]): Promise<{ rows: Record<string, any>[]; restore: string | null }> {
  const t: any = tables[table];
  return exclusive(db, async () => ({
    restore: await pendingRestore(db),
    rows: await (db as any).select().from(t).where(inArray(t.id, ids)),
  }));
}

/** Makes the rows as they are here newer than the server's versions of them, and queues them again. */
export function outdo(db: Db, table: TableName, theirs: Record<string, any>[]): Promise<void> {
  const d = db as any;
  const t: any = tables[table];
  const s = stateOf(db);
  return runTx(db, async () => {
    for (const { id, updatedAt: other } of theirs) {
      const [mine] = await d.select({ updatedAt: t.updatedAt }).from(t).where(eq(t.id, id)).limit(1);
      const updatedAt = stamp(s, isoMs(mine?.updatedAt) > isoMs(other) ? mine.updatedAt : other);
      await d.update(t).set({ updatedAt }).where(eq(t.id, id));
      await enqueue(d, table, id, updatedAt);
    }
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
