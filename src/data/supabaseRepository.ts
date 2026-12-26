import type { SupabaseClient } from '@supabase/supabase-js';
import { uuidv7 } from 'uuidv7';
import { toOwner } from '../platform/limitedFetch';
import { ALL_TABLES, type ExistingOpts, ID_WRITE, isoMs, type Repository, type TableName, UNDONE_FLAG, type UpsertInput } from './repository';

// Web Repository: talks to Supabase Postgres directly over PostgREST, with the same semantics
// as sqliteRepository (stamped updatedAt, soft deletes, budgets id = budgetId, one live
// assignment per (category, month)). Server-side, lww_guard rejects writes older than the stored
// row and RLS restricts every query to the caller's budgets.

type Row = Record<string, any>;

/** Server-only columns that are not part of the domain row types. */
const SERVER_ONLY = new Set(['server_updated_at']);

export const toSnake = (k: string) => k.replace(/[A-Z]/g, (c) => `_${c.toLowerCase()}`);
export const toCamel = (k: string) => k.replace(/_([a-z0-9])/g, (_, c: string) => c.toUpperCase());

export function toDb(row: Row): Row {
  const out: Row = {};
  for (const [k, v] of Object.entries(row)) if (v !== undefined) out[toSnake(k)] = v;
  return out;
}

export function fromDb<T>(row: Row): T {
  const out: Row = {};
  for (const [k, v] of Object.entries(row)) {
    if (SERVER_ONLY.has(k)) continue;
    // timestamptz comes back as e.g. "2026-12-09T10:00:00.123+00:00"; keep the client's ISO form.
    out[toCamel(k)] = k === 'updated_at' && typeof v === 'string' ? new Date(v).toISOString() : v;
  }
  return out as T;
}

function check<D>(res: { data: D; error: { message: string } | null }): D {
  if (res.error) throw toOwner(res.error);
  return res.data;
}

/** Per-client state: listeners and a monotonic clock shared by all repos on the client. */
type ClientState = { listeners: Set<(t: TableName) => void>; lastStamp: number };
const states = new WeakMap<object, ClientState>();
function stateOf(client: SupabaseClient): ClientState {
  let s = states.get(client);
  if (!s) states.set(client, (s = { listeners: new Set(), lastStamp: 0 }));
  return s;
}

/**
 * ISO timestamp, strictly increasing per client so a re-edit within the same ms is "newer", and
 * past `stored` (the row's current updated_at) so an edit beats a row stamped by a clock that runs ahead.
 */
function stamp(s: ClientState, stored?: string | null): string {
  s.lastStamp = Math.max(Date.now(), s.lastStamp + 1, isoMs(stored) + 1);
  return new Date(s.lastStamp).toISOString();
}

/** PostgREST's default "Max rows": a response never holds more, so list() pages by this size. */
export const PAGE_SIZE = 1000;
/** Ids per `.in('id', …)` filter: 200 uuids keep the URL near 8 KB. */
export const ID_CHUNK = ID_WRITE;

export function createSupabaseRepository(client: SupabaseClient, budgetId: string): Repository {
  return makeRepo(client, budgetId, null);
}

/** `touched` is non-null inside transaction(): notifications are buffered there. */
function makeRepo(
  client: SupabaseClient,
  budgetId: string,
  touched: Set<TableName> | null,
): Repository {
  const s = stateOf(client);
  const notify = (t: TableName) => {
    if (touched) touched.add(t);
    else for (const cb of [...s.listeners]) cb(t);
  };

  /**
   * Rows by id (deleted rows included), `columns` selected, in chunks of ID_CHUNK ids so the
   * `.in('id', …)` filter keeps the request URL short.
   */
  async function rowsByIds(table: TableName, columns: string, ids: string[], opts?: ExistingOpts): Promise<Row[]> {
    const out: Row[] = [];
    for (let i = 0; i < ids.length; i += ID_CHUNK) {
      const chunk = ids.slice(i, i + ID_CHUNK);
      let q = client.from(table).select(columns).eq('budget_id', budgetId).in('id', chunk);
      if (opts?.butUndone) q = q.or(`deleted.eq.false,flag.is.null,flag.neq.${UNDONE_FLAG}`);
      out.push(...((check(await q) ?? []) as Row[]));
    }
    return out;
  }

  /** Stored updated_at by id (deleted rows included) for the rows about to be written. */
  async function storedStamps(table: TableName, ids: string[]): Promise<Map<string, string>> {
    const rows = await rowsByIds(table, 'id, updated_at', ids);
    return new Map(rows.map((r) => [r.id as string, r.updated_at as string]));
  }

  /** DB-shaped rows for upsert: ids resolved (budget row, live assignment), sync fields stamped. */
  async function prepare(table: TableName, rows: Row[]): Promise<Row[]> {
    const ids: string[] = [];
    const stored = new Map<string, string>();
    for (const input of rows) {
      let id: string = input.id ?? uuidv7();
      if (table === 'budgets') id = budgetId;
      if (table === 'assignments') {
        // One live row per (category, month): reuse its id so the write replaces it.
        const existing = check(
          await client
            .from(table)
            .select('id, updated_at')
            .eq('budget_id', budgetId)
            .eq('category_id', input.categoryId)
            .eq('month', input.month)
            .eq('deleted', false)
            .limit(1),
        ) as Row[] | null;
        if (existing?.[0]) {
          id = existing[0].id;
          stored.set(id, existing[0].updated_at);
        }
      }
      ids.push(id);
    }
    // Only ids the caller chose can already exist (new ids are fresh uuidv7s).
    const known = ids.filter((id, i) => !stored.has(id) && (rows[i].id !== undefined || table === 'budgets'));
    for (const [id, at] of await storedStamps(table, known)) stored.set(id, at);
    return rows.map((input, i) =>
      toDb({ ...input, id: ids[i], budgetId, updatedAt: stamp(s, stored.get(ids[i])), deleted: false }),
    );
  }

  /** The live rows that `filter` leaves. The server silently caps each response (hosted default 1000 rows): page by id until a short page. */
  async function pages<T>(table: TableName, filter: (q: any) => any): Promise<T[]> {
    const out: T[] = [];
    for (let from = 0; ; from += PAGE_SIZE) {
      const q = filter(client.from(table).select('*').eq('deleted', false).eq('budget_id', budgetId));
      const rows = (check(await q.order('id').range(from, from + PAGE_SIZE - 1)) ?? []) as Row[];
      for (const r of rows) out.push(fromDb<T>(r));
      if (rows.length < PAGE_SIZE) return out;
    }
  }

  const repo: Repository = {
    async list<T>(table: TableName, where?: Partial<T>): Promise<T[]> {
      return pages<T>(table, (q) => {
        for (const [k, v] of Object.entries(where ?? {})) {
          if (v === undefined) continue;
          q = v === null ? q.is(toSnake(k), null) : q.eq(toSnake(k), v);
        }
        return q;
      });
    },

    async listIn<T>(table: TableName, column: keyof T & string, values: string[]): Promise<T[]> {
      const wanted = [...new Set(values)];
      const out: T[] = [];
      for (let i = 0; i < wanted.length; i += ID_CHUNK)
        out.push(...(await pages<T>(table, (q) => q.in(toSnake(column), wanted.slice(i, i + ID_CHUNK)))));
      return out;
    },

    async get<T>(table: TableName, id: string): Promise<T | null> {
      const row = check(
        await client
          .from(table)
          .select('*')
          .eq('id', id)
          .eq('deleted', false)
          .eq('budget_id', budgetId)
          .maybeSingle(),
      );
      return row ? fromDb<T>(row as Row) : null;
    },

    async getIncludingDeleted<T>(table: TableName, id: string): Promise<T | null> {
      const row = check(await client.from(table).select('*').eq('id', id).eq('budget_id', budgetId).maybeSingle());
      return row ? fromDb<T>(row as Row) : null;
    },

    async existingIds(table: TableName, ids: string[], opts?: ExistingOpts): Promise<Set<string>> {
      return new Set((await rowsByIds(table, 'id', ids, opts)).map((r) => r.id as string));
    },

    async upsert<T>(table: TableName, row: UpsertInput<T>): Promise<T> {
      const values = await prepare(table, [row as Row]);
      const saved = check(await client.from(table).upsert(values[0], { onConflict: 'id' }).select().single());
      notify(table);
      return fromDb<T>(saved as Row);
    },

    async upsertMany<T>(table: TableName, rows: UpsertInput<T>[]): Promise<T[]> {
      if (rows.length === 0) return [];
      const values = await prepare(table, rows as Row[]);
      // One INSERT … ON CONFLICT statement: PostgREST applies the whole array or none of it.
      const saved = (check(await client.from(table).upsert(values, { onConflict: 'id' }).select()) ?? []) as Row[];
      notify(table);
      const byId = new Map(saved.map((r) => [r.id as string, r]));
      return values.map((v) => fromDb<T>(byId.get(v.id) ?? v));
    },

    async softDelete(table: TableName, id: string): Promise<void> {
      const stored = await storedStamps(table, [id]);
      check(
        await client
          .from(table)
          .update({ deleted: true, updated_at: stamp(s, stored.get(id)) })
          .eq('id', id)
          .eq('budget_id', budgetId),
      );
      notify(table);
    },

    async softDeleteMany(table: TableName, ids: string[]): Promise<void> {
      if (ids.length === 0) return;
      const newest = Math.max(0, ...[...(await storedStamps(table, ids)).values()].map(isoMs));
      // One UPDATE: all of them or none.
      check(
        await client
          .from(table)
          .update({ deleted: true, updated_at: stamp(s, new Date(newest).toISOString()) })
          .in('id', ids)
          .eq('budget_id', budgetId),
      );
      notify(table);
    },

    async updateMany<T>(table: TableName, ids: string[], values: Partial<T>): Promise<void> {
      if (ids.length === 0) return;
      const newest = Math.max(0, ...[...(await storedStamps(table, ids)).values()].map(isoMs));
      check(
        await client
          .from(table)
          .update(toDb({ ...values, updatedAt: stamp(s, new Date(newest).toISOString()) }))
          .in('id', ids)
          .eq('budget_id', budgetId)
          .eq('deleted', false),
      );
      notify(table);
    },

    /**
     * NOT atomic: PostgREST has no multi-request transactions, so each write inside fn commits
     * on its own and a failure part-way leaves earlier writes in place (multi-row web writes are
     * best-effort). What this does provide is batched notifications: onChange fires once per
     * touched table after fn settles (also when it throws, since earlier writes did land).
     */
    async transaction<R>(fn: (r: Repository) => Promise<R>): Promise<R> {
      if (touched) return fn(repo); // nested: join the outer batch
      const batch = new Set<TableName>();
      try {
        return await fn(makeRepo(client, budgetId, batch));
      } finally {
        for (const t of batch) for (const cb of [...s.listeners]) cb(t);
      }
    },

    onChange(cb) {
      s.listeners.add(cb);
      return () => {
        s.listeners.delete(cb);
      };
    },

    refresh() {
      for (const t of ALL_TABLES) for (const cb of [...s.listeners]) cb(t);
    },

    isPiecemeal: true,
  };
  return repo;
}
