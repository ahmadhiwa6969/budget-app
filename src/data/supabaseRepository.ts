import type { SupabaseClient } from '@supabase/supabase-js';
import { uuidv7 } from 'uuidv7';
import type { Repository, TableName, UpsertInput } from './repository';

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
  if (res.error) throw new Error(res.error.message);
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

/** ISO timestamp, strictly increasing per client so a re-edit within the same ms is "newer". */
function stamp(s: ClientState): string {
  s.lastStamp = Math.max(Date.now(), s.lastStamp + 1);
  return new Date(s.lastStamp).toISOString();
}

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

  const repo: Repository = {
    async list<T>(table: TableName, where?: Partial<T>): Promise<T[]> {
      let q = client.from(table).select('*').eq('deleted', false).eq('budget_id', budgetId);
      for (const [k, v] of Object.entries(where ?? {})) {
        if (v === undefined) continue;
        q = v === null ? q.is(toSnake(k), null) : q.eq(toSnake(k), v);
      }
      const rows = check(await q) ?? [];
      return (rows as Row[]).map((r) => fromDb<T>(r));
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

    async upsert<T>(table: TableName, row: UpsertInput<T>): Promise<T> {
      const input = row as Row;
      let id: string = input.id ?? uuidv7();
      if (table === 'budgets') id = budgetId;
      if (table === 'assignments') {
        // One live row per (category, month): reuse its id so the write replaces it.
        const existing = check(
          await client
            .from(table)
            .select('id')
            .eq('budget_id', budgetId)
            .eq('category_id', input.categoryId)
            .eq('month', input.month)
            .eq('deleted', false)
            .limit(1),
        ) as Row[] | null;
        if (existing?.[0]) id = existing[0].id;
      }
      const values = toDb({ ...input, id, budgetId, updatedAt: stamp(s), deleted: false });
      const saved = check(
        await client.from(table).upsert(values, { onConflict: 'id' }).select().single(),
      );
      notify(table);
      return fromDb<T>(saved as Row);
    },

    async softDelete(table: TableName, id: string): Promise<void> {
      check(
        await client
          .from(table)
          .update({ deleted: true, updated_at: stamp(s) })
          .eq('id', id)
          .eq('budget_id', budgetId),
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
  };
  return repo;
}
