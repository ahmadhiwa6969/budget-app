import type { SupabaseClient } from '@supabase/supabase-js';
import { LOGIN_NOT_RENEWED, NO_ANSWER, toOwner } from '../platform/limitedFetch';
import { ALL_TABLES, type ExistingOpts, isoMs, Overtaken, type Repository, type Settled, type TableName, Unanswered, UNDONE_FLAG } from './repository';
import { type Call, openTransaction, type Reader, ReadTwoWays, type Row, toSnake, type Where } from './webTransaction';

// Web Repository: reads Supabase Postgres directly over PostgREST, and writes with commit_changes (supabase/migrations/0005), which does all
// of a transaction or nothing. The same semantics as sqliteRepository (stamped updatedAt, soft deletes, budgets id = budgetId, one live
// assignment per (category, month)). RLS restricts every query to the caller's budgets.

/** Server-only columns that are not part of the domain row types. */
const SERVER_ONLY = new Set(['server_updated_at']);

export { toSnake };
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

/** What went wrong, in words for the owner. The server's own text can be about its insides, and hold the values of a row. */
function failure({ error, status = 0 }: Answer<unknown>): Error {
  const code = error?.code ?? '';
  const own = toOwner(error ?? { message: '' }).message;
  const isLogin = status === 401 || own === LOGIN_NOT_RENEWED;
  const text = isLogin ? LOGIN_NOT_RENEWED : isRefusal({ data: null, error, status }) ? "The server couldn't do this. Please try again." : NO_ANSWER;
  return Object.assign(new Error(text), code && { code }, status && { status });
}

function check<D>(res: Answer<D>): D {
  if (res.error) throw failure(res);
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

/** commit_changes: something is not as it was read. */
const CHANGED = 'W0001';
/** The same, and every row has been changed since. */
const ALL_CHANGED = 'W0002';
/** Another device has just made one of the rows; or Postgres ended one of two transactions that waited for each other, or that waited too long. */
const TAKEN = '23505';
const STUCK = /^(40001|40P01|55P03)$/;
/** So often a transaction runs when other devices are faster. */
const RUNS = 3;
/** So often a call is sent when nobody answers. */
const SENDS = 2;

/** Per-client state: listeners, a monotonic clock and the queue of transactions, shared by all repos on the client. */
type ClientState = { listeners: Set<(t: TableName) => void>; lastStamp: number; last: Promise<unknown> };
const states = new WeakMap<object, ClientState>();
function stateOf(client: SupabaseClient): ClientState {
  let s = states.get(client);
  if (!s) states.set(client, (s = { listeners: new Set(), lastStamp: 0, last: Promise.resolve() }));
  return s;
}

/** PostgREST's default "Max rows": a response never holds more, so list() pages by this size. */
export const PAGE_SIZE = 1000;
/** Values per `.in(…)` filter: 200 uuids keep the URL near 8 KB. */
export const ID_CHUNK = 200;

export function createSupabaseRepository(client: SupabaseClient, budgetId: string): Repository {
  const s = stateOf(client);
  const notify = (tables: Iterable<TableName>) => {
    for (const t of tables) for (const cb of [...s.listeners]) cb(t);
  };
  function exclusive<R>(fn: () => Promise<R>): Promise<R> {
    const next = s.last.then(fn, fn);
    s.last = next.catch(() => undefined);
    return next;
  }
  /**
   * ISO timestamp, strictly increasing per client so a re-edit within the same ms is "newer", and later than those that the row has, so
   * an edit beats a row stamped by a clock that runs ahead. By how much is chance: two devices that do the same to such a row at the same
   * moment must not give it the same time, for by that commit_changes knows a call that it has done already.
   */
  function stamp(...past: (string | undefined)[]): string {
    const now = Math.max(Date.now(), s.lastStamp + 1);
    const latest = Math.max(...past.map(isoMs));
    s.lastStamp = latest < now ? now : latest + 1 + Math.floor(Math.random() * 1000);
    return new Date(s.lastStamp).toISOString();
  }

  /** `ask` for so many values at a time that they fit in an address. */
  async function inParts<T>(values: string[], ask: (some: string[]) => Promise<T[]>): Promise<T[]> {
    const parts = Array.from({ length: Math.ceil(values.length / ID_CHUNK) }, (_, i) => values.slice(i * ID_CHUNK, (i + 1) * ID_CHUNK));
    return (await Promise.all(parts.map(ask))).flat();
  }

  /** Rows by id (deleted rows included), `columns` selected. */
  const rowsByIds = (table: TableName, columns: string, ids: string[], opts?: ExistingOpts): Promise<Row[]> =>
    inParts(ids, async (some) => {
      let q = client.from(table).select(columns).eq('budget_id', budgetId).in('id', some);
      if (opts?.butUndone) q = q.or(`deleted.eq.false,flag.is.null,flag.neq.${UNDONE_FLAG}`);
      return (check(await q) ?? []) as Row[];
    });

  /** The live rows that `filter` leaves. The server silently caps each response (hosted default 1000 rows): page by id until a short page. */
  async function pages(table: TableName, filter: (q: any) => any): Promise<Row[]> {
    const out: Row[] = [];
    for (let from = 0; ; from += PAGE_SIZE) {
      const q = filter(client.from(table).select('*').eq('deleted', false).eq('budget_id', budgetId));
      const rows = (check(await q.order('id').range(from, from + PAGE_SIZE - 1)) ?? []) as Row[];
      for (const r of rows) out.push(fromDb<Row>(r));
      if (rows.length < PAGE_SIZE) return out;
    }
  }

  /** The live rows whose columns have one of these values each. Only one of the columns may have many. */
  function live(table: TableName, where: Where): Promise<Row[]> {
    const long = Object.keys(where).find((k) => where[k].length > 1);
    const ask = (some?: unknown[]) =>
      pages(table, (q) => {
        for (const [k, values] of Object.entries(where)) {
          const [v] = values;
          q = k === long ? q.in(toSnake(k), some!) : v === null ? q.is(toSnake(k), null) : q.eq(toSnake(k), v);
        }
        return q;
      });
    return long ? inParts(where[long] as string[], ask) : ask();
  }

  const reader: Reader = { byIds: async (table, ids) => (await rowsByIds(table, '*', ids)).map((r) => fromDb<Row>(r)), live };

  /**
   * Sends what a transaction writes, and again when nobody answers. `isAgain`: it was sent before, and nobody knows what became of it;
   * then a refusal of this one says nothing about that. Throws what the server refuses for good. Null: nobody answered.
   */
  async function send(call: Call, isAgain: boolean): Promise<Settled | null> {
    let isUnsure = isAgain;
    for (let n = 0; n < SENDS; n++) {
      const res: Answer<unknown> = await client.rpc('commit_changes', call);
      const code = res.error?.code ?? '';
      if (!res.error) return 'done';
      if (code === CHANGED || code === TAKEN) return 'never';
      if (code === ALL_CHANGED) return isUnsure ? 'unknown' : 'never';
      // It never left.
      if (!isUnsure && toOwner(res.error).message === LOGIN_NOT_RENEWED) throw failure(res);
      if (!isRefusal(res)) isUnsure = true;
      else if (!isUnsure) {
        if (STUCK.test(code)) return 'never';
        throw failure(res);
      }
    }
    return null;
  }

  async function run<R>(fn: (r: Repository) => Promise<R>): Promise<R> {
    for (let n = 0; n < RUNS; n++) {
      const tx = openTransaction(reader, budgetId, stamp);
      let result: R;
      try {
        result = await fn(tx.repo);
      } catch (e) {
        if (e instanceof ReadTwoWays) continue;
        throw e;
      }
      const call = tx.call();
      const outcome = call ? await send(call, false) : 'done';
      if (outcome === 'done' || outcome === null) notify(tx.touched);
      if (outcome === 'done') return result;
      if (outcome === null)
        throw new Unanswered(result, tx.changes(), () =>
          exclusive(async () => {
            const settled = await send(call!, true);
            if (!settled) throw new Error(NO_ANSWER);
            notify(tx.touched);
            return settled;
          }),
        );
    }
    notify(ALL_TABLES); // what the screens show is old
    throw new Overtaken();
  }

  const repo: Repository = {
    list: <T>(table: TableName, where: Partial<T> = {}) =>
      live(table, Object.fromEntries(Object.entries(where).flatMap(([k, v]) => (v === undefined ? [] : [[k, [v]]])))) as Promise<T[]>,

    listIn: async <T>(table: TableName, column: keyof T & string, values: string[]) => (values.length ? await live(table, { [column]: [...new Set(values)] }) : []) as T[],

    async get<T>(table: TableName, id: string): Promise<T | null> {
      const row = await repo.getIncludingDeleted<T & { deleted: boolean }>(table, id);
      return row?.deleted ? null : row;
    },

    async getIncludingDeleted<T>(table: TableName, id: string): Promise<T | null> {
      const row = check(await client.from(table).select('*').eq('id', id).eq('budget_id', budgetId).maybeSingle());
      return row ? fromDb<T>(row as Row) : null;
    },

    async existingIds(table: TableName, ids: string[], opts?: ExistingOpts): Promise<Set<string>> {
      return new Set((await rowsByIds(table, 'id', ids, opts)).map((r) => r.id as string));
    },

    upsert: (table, row) => repo.transaction((tx) => tx.upsert(table, row)),
    upsertMany: (table, rows) => repo.transaction((tx) => tx.upsertMany(table, rows)),
    softDelete: (table, id) => repo.transaction((tx) => tx.softDelete(table, id)),
    softDeleteMany: (table, ids) => repo.transaction((tx) => tx.softDeleteMany(table, ids)),
    updateMany: (table, ids, values) => repo.transaction((tx) => tx.updateMany(table, ids, values)),
    transaction: (fn) => exclusive(() => run(fn)),
    isTimed: true,

    onChange(cb) {
      s.listeners.add(cb);
      return () => {
        s.listeners.delete(cb);
      };
    },

    refresh: () => notify(ALL_TABLES),
  };
  return repo;
}
