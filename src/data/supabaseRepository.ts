import type { SupabaseClient } from '@supabase/supabase-js';
import { uuidv7 } from 'uuidv7';
import { toOwner } from '../platform/limitedFetch';
import { ALL_TABLES, type ExistingOpts, ID_WRITE, isoMs, Overtaken, type Repository, type Sent, type TableName, Unanswered, UNDONE_FLAG, type UpsertInput } from './repository';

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

type Answer<D> = { data: D; error: { message: string; code?: string } | null; status?: number };

function check<D>(res: Answer<D>): D {
  if (res.error) throw toOwner(res.error, res.status);
  return res.data;
}

/** Codes after which nobody knows whether the statement ended: the database, or the way to it, went away. */
const CUT_OFF = /^(08...|40003|57P0.|PGRST001)$/;
/** Whether Postgres or PostgREST refused the request, which then wrote nothing. A gateway in between knows nothing about that. */
function isRefusal({ error, status = 0 }: Answer<unknown>): boolean {
  if (status >= 400 && status < 500) return status !== 408;
  const code = error?.code ?? '';
  return (status >= 500 || !status) && /^(PGRST\d+|\d[\dA-Z]{4}|[A-Z][\dA-Z]\d{3})$/.test(code) && !CUT_OFF.test(code);
}

/** How often a change that leaves the rest of the row is sent when another device is faster. */
const TRIES = 3;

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

  /**
   * Sends a write of these rows. The server leaves out those that are newer there (lww_guard) and answers with what it has: returns the
   * answer, and the ids of the rows that this write did not change.
   */
  async function send(table: TableName, sent: Sent[], query: PromiseLike<Answer<unknown>>): Promise<{ rows: Row[]; kept: string[] }> {
    let res: Answer<unknown>;
    try {
      res = await query;
    } finally {
      notify(table); // also when it isn't known what became of it
    }
    if (res.error) throw isRefusal(res) ? toOwner(res.error, res.status) : new Unanswered(toOwner(res.error).message, sent);
    const rows = [res.data ?? []].flat() as Row[];
    const at = new Map(sent.map((r) => [r.id, isoMs(r.updatedAt)]));
    return { rows, kept: rows.filter((r) => r.updated_at !== undefined && isoMs(r.updated_at) !== at.get(r.id)).map((r) => r.id as string) };
  }

  /**
   * Writes `values` into rows, whose other columns stay. A row that another device changed since its time was read gets them on top of that
   * change, as if this had come a moment later.
   */
  async function change(table: TableName, ids: string[], values: Row, isOnlyLive: boolean): Promise<void> {
    const landed: Sent[] = [];
    let left = ids;
    for (let i = 0; i < TRIES && left.length; i++) {
      const newest = Math.max(0, ...[...(await storedStamps(table, left)).values()].map(isoMs));
      const updatedAt = stamp(s, new Date(newest).toISOString());
      const sent = left.map((id) => ({ id, updatedAt }));
      // One UPDATE: all of them or none.
      let q = client.from(table).update(toDb({ ...values, updatedAt })).in('id', left).eq('budget_id', budgetId);
      if (isOnlyLive) q = q.eq('deleted', false);
      const { kept } = await send(table, sent, q.select('id, updated_at')).catch((e) => {
        throw e instanceof Unanswered ? new Unanswered(e.message, [...landed, ...e.sent]) : e;
      });
      landed.push(...sent.filter((r) => !kept.includes(r.id)));
      left = kept;
    }
    if (left.length) throw new Overtaken(landed.map((r) => r.id));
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

    async stampsOf(table: TableName, ids: string[]): Promise<Map<string, string>> {
      return new Map([...(await storedStamps(table, ids))].map(([id, at]) => [id, new Date(at).toISOString()]));
    },

    async upsert<T>(table: TableName, row: UpsertInput<T>): Promise<T> {
      return (await repo.upsertMany<T>(table, [row]))[0];
    },

    async upsertMany<T>(table: TableName, rows: UpsertInput<T>[]): Promise<T[]> {
      if (rows.length === 0) return [];
      const values = await prepare(table, rows as Row[]);
      const sent = values.map((v) => ({ id: v.id as string, updatedAt: v.updated_at as string }));
      // One INSERT … ON CONFLICT statement: PostgREST applies the whole array or none of it.
      const { rows: saved, kept } = await send(table, sent, client.from(table).upsert(values.length === 1 ? values[0] : values, { onConflict: 'id' }).select());
      if (kept.length) throw new Overtaken(sent.map((r) => r.id).filter((id) => !kept.includes(id)));
      const byId = new Map(saved.map((r) => [r.id as string, r]));
      return values.map((v) => fromDb<T>(byId.get(v.id) ?? v));
    },

    softDelete: (table: TableName, id: string) => change(table, [id], { deleted: true }, false),

    softDeleteMany: (table: TableName, ids: string[]) => change(table, ids, { deleted: true }, false),

    updateMany: <T>(table: TableName, ids: string[], values: Partial<T>) => change(table, ids, values as Row, true),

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
