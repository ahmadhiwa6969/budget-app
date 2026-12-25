import type { SupabaseClient } from '@supabase/supabase-js';
import type { BaseSQLiteDatabase } from 'drizzle-orm/sqlite-core';
import type { Repository, TableName } from '../repository';
import {
  applyRemote,
  clearOutbox,
  getSetting,
  isRestoreWaiting,
  outdo,
  readOutbox,
  readRows,
  readRowsToPush,
  readUpload,
  setSetting,
} from '../sqliteRepository';
import { fromDb, toDb } from '../supabaseRepository';
import { isoMs, mergeRow } from './merge';

// Android sync: push the local outbox to Supabase, then pull remote changes per table.
// Last-write-wins per row on the client updatedAt (server lww_guard + mergeRow locally).

type Db = BaseSQLiteDatabase<'sync' | 'async', any, any>;
type Row = Record<string, any>;

export type SyncStatus = 'idle' | 'syncing' | 'offline' | 'error';
export type SyncResult = { status: SyncStatus; pushed: number; pulled: number; error?: unknown };

/**
 * The server. Each request ends by itself when the server is silent (platform/limitedFetch.ts), and at once with `stop`; either
 * way it counts as a network failure.
 */
export interface RemoteStore {
  /**
   * Upsert rows by id. The server keeps the newer updatedAt; rows it kept instead of ours come
   * back in rejectedNewer. Throws TypeError on network failure, an Error with `code` otherwise.
   */
  push(table: TableName | string, rows: Row[], stop?: AbortSignal): Promise<{ rejectedNewer: Row[]; applied?: Row[] }>;
  /**
   * Rows changed since cursor (opaque; null = from the beginning). `more` means another page
   * is available right away; the cursor is safe to persist after every page.
   */
  pullSince(
    table: TableName | string,
    cursor: string | null,
    stop?: AbortSignal,
  ): Promise<{ rows: Row[]; cursor: string | null; more?: boolean }>;
  /** Make sure the budget exists remotely (and the caller is a member). Idempotent. */
  ensureBudget?(name: string, stop?: AbortSignal): Promise<void>;
}

/**
 * Dependency order: parents before children. Schedules after the payments that they count: a device that has the count without the
 * payment, or the payment that was undone, would take it for entered.
 */
export const SYNC_ORDER: TableName[] = [
  'budgets',
  'accounts',
  'category_groups',
  'categories',
  'payees',
  'transactions',
  'subtransactions',
  'scheduled_transactions',
  'assignments',
  'transfer_shortcuts',
  'rates',
  'budget_settings',
];

// ---------------------------------------------------------------- Supabase remote

export const PULL_PAGE = 500;
const OVERLAP_MS = 5000;

type PgRes = { data: any; error: { message: string; code?: string } | null; status?: number };

function check(res: PgRes) {
  if (!res.error) return;
  // postgrest-js turns fetch failures (offline, DNS, timeout) into status 0 instead of throwing.
  if (res.status === 0) throw new TypeError(`Network request failed: ${res.error.message}`);
  throw Object.assign(new Error(res.error.message), { code: res.error.code });
}

/**
 * Cursor format: "<server_updated_at>" (resume with a 5 s overlap, because server_updated_at is
 * the transaction start time and a long transaction can commit after later ones), or
 * "<server_updated_at>|<id>" (keyset continuation after a full page, so a burst of more than one
 * page within the overlap window still makes progress).
 */
export function supabaseRemote(client: SupabaseClient, budgetId: string): RemoteStore {
  const until = <Q extends { abortSignal(stop: AbortSignal): Q }>(query: Q, stop?: AbortSignal) => (stop ? query.abortSignal(stop) : query);
  return {
    async ensureBudget(name, stop) {
      check((await until(client.rpc('create_budget', { p_id: budgetId, p_name: name }), stop)) as PgRes);
    },

    async push(table, rows, stop) {
      if (!rows.length) return { applied: [], rejectedNewer: [] };
      const res = (await until(client.from(table).upsert(rows.map(toDb), { onConflict: 'id' }), stop).select()) as PgRes;
      check(res);
      const sent = new Map(rows.map((r) => [r.id as string, isoMs(r.updatedAt)]));
      const applied: Row[] = [];
      const rejectedNewer: Row[] = [];
      for (const r of (res.data ?? []) as Row[]) {
        const row = fromDb<Row>(r);
        const mine = sent.get(row.id);
        (mine !== undefined && isoMs(row.updatedAt) > mine ? rejectedNewer : applied).push(row);
      }
      return { applied, rejectedNewer };
    },

    async pullSince(table, cursor, stop) {
      const [ts, afterId] = cursor ? cursor.split('|') : [null, undefined];
      let q = until(client.from(table).select('*'), stop).eq('budget_id', budgetId);
      if (ts && afterId) {
        q = q.or(
          `server_updated_at.gt."${ts}",and(server_updated_at.eq."${ts}",id.gt.${afterId})`,
        );
      } else if (ts) {
        q = q.gt('server_updated_at', new Date(isoMs(ts) - OVERLAP_MS).toISOString());
      }
      const res = (await q
        .order('server_updated_at', { ascending: true })
        .order('id', { ascending: true })
        .limit(PULL_PAGE)) as PgRes;
      check(res);
      const data = (res.data ?? []) as Row[];
      if (!data.length) return { rows: [], cursor: ts, more: false };
      const last = data[data.length - 1];
      const lastTs: string = last.server_updated_at;
      const more = data.length === PULL_PAGE;
      let next = more ? `${lastTs}|${last.id}` : lastTs;
      // A page of overlap rows only must not move a plain cursor backwards.
      if (!more && ts && !afterId && isoMs(ts) > isoMs(lastTs)) next = ts;
      return { rows: data.map((r) => fromDb<Row>(r)), cursor: next, more };
    },
  };
}

// ---------------------------------------------------------------- engine

type AppStateLike = {
  addEventListener(type: 'change', cb: (state: string) => void): { remove(): void };
};

export type SyncEngineDeps = {
  db: Db;
  repo: Repository;
  remote: RemoteStore;
  budgetId: string;
  /** Tables to pull (pushed tables come from the outbox). Sorted into SYNC_ORDER. */
  tables?: TableName[];
  /** React Native AppState (injected so the engine has no RN dependency). */
  appState?: AppStateLike;
};

export type SyncEngine = {
  syncNow(): Promise<SyncResult>;
  start(): void;
  /** Also ends a run in flight, as offline. What the server still answers to it is not written: the database may be another account's soon. */
  stop(): void;
  status$: { subscribe(cb: (s: SyncStatus) => void): () => void };
  readonly status: SyncStatus;
  readonly lastError: unknown;
  readonly lastSyncedAt: string | null;
};

const PUSH_BATCH = 200;
const DEBOUNCE_MS = 2000;
const INTERVAL_MS = 60_000;
const DEFAULT_BUDGET_NAME = 'My Budget';
/** '1' once the budget exists on the server, with this user as its member. */
export const KEY_BUDGET_CREATED = 'sync.budgetCreated';

export function isNetworkError(e: unknown): boolean {
  return e instanceof TypeError && /network|fetch|timed? ?out|abort/i.test(e.message);
}

const isUniqueViolation = (e: unknown) => (e as any)?.code === '23505';

/** Same updatedAt and same content: re-applying would be a no-op write. */
function sameRow(local: Row, remote: Row): boolean {
  if (local.updatedAt !== remote.updatedAt) return false;
  for (const k of Object.keys(remote)) {
    if (JSON.stringify(local[k] ?? null) !== JSON.stringify(remote[k] ?? null)) return false;
  }
  return true;
}

const acceptRemote = (local: Row | null, remote: Row) =>
  mergeRow(local as any, remote as any) === 'take_remote' && !(local && sameRow(local, remote));

export function createSyncEngine(deps: SyncEngineDeps): SyncEngine {
  const { db, repo, remote, appState } = deps;
  const pullTables = SYNC_ORDER.filter((t) => (deps.tables ?? SYNC_ORDER).includes(t));

  let status: SyncStatus = 'idle';
  let lastError: unknown = null;
  let lastSyncedAt: string | null = null;
  const listeners = new Set<(s: SyncStatus) => void>();
  const setStatus = (s: SyncStatus) => {
    status = s;
    for (const cb of [...listeners]) cb(s);
  };

  let inflight: Promise<SyncResult> | null = null;
  /** Of the run in flight. */
  let ending = new AbortController();
  let assignmentCursorReset = false;
  let started = false;
  let debounce: ReturnType<typeof setTimeout> | null = null;
  let interval: ReturnType<typeof setInterval> | null = null;
  let unsubs: (() => void)[] = [];

  /** One request of the run in flight. When the run is ended nobody waits for the answer, and one that comes late is dropped. */
  async function ask<T>(request: (stop: AbortSignal) => Promise<T>): Promise<T> {
    const stop = ending.signal;
    const mustRun = () => {
      if (stop.aborted) throw new TypeError('Network request aborted: the sync was stopped.');
    };
    mustRun();
    let onStop = () => {};
    const stopped = new Promise<void>((resolve) => (onStop = resolve));
    stop.addEventListener('abort', onStop);
    try {
      const answer = await Promise.race([request(stop), stopped]);
      mustRun();
      return answer as T;
    } finally {
      stop.removeEventListener('abort', onStop);
    }
  }

  // ---- pull

  type Pulled = { rows: Row[]; cursor: string | null };

  /** All changed rows of a table, not stored yet. */
  async function fetchTable(table: TableName): Promise<Pulled> {
    const rows: Row[] = [];
    let cursor = (await getSetting(db, `sync.cursor.${table}`)) || null;
    for (;;) {
      const page = await ask((stop) => remote.pullSince(table, cursor, stop));
      rows.push(...page.rows);
      const moved = page.cursor !== cursor;
      cursor = page.cursor;
      if (!page.more || !moved) return { rows, cursor };
    }
  }

  async function pullTable(table: TableName): Promise<number> {
    const key = `sync.cursor.${table}`;
    let cursor = (await getSetting(db, key)) || null; // '' = reset
    let pulled = 0;
    for (;;) {
      const page = await ask((stop) => remote.pullSince(table, cursor, stop));
      if (page.rows.length) {
        await applyRemote(db, table, page.rows, { accept: acceptRemote });
        pulled += page.rows.length;
      }
      const moved = page.cursor !== cursor;
      if (moved && page.cursor != null) await setSetting(db, key, page.cursor);
      cursor = page.cursor;
      if (!page.more || !moved) return pulled;
    }
  }

  // ---- push

  async function ensureBudget(): Promise<void> {
    const { ensureBudget: ensure } = remote;
    if (!ensure) return;
    if ((await getSetting(db, KEY_BUDGET_CREATED)) === '1') return;
    const [budget] = await readRows(db, 'budgets', [deps.budgetId]);
    await ask((stop) => ensure.call(remote, budget?.name ?? DEFAULT_BUDGET_NAME, stop));
    await setSetting(db, KEY_BUDGET_CREATED, '1');
  }

  type Entry = { table: string; rowId: string; updatedAt: string };
  const keyOf = (e: Entry) => `${e.table}|${e.rowId}|${e.updatedAt}`;

  /** The server's newer versions of schedules that this device wanted to push, with the outbox entries of its own. */
  type Held = { rows: Row[]; entries: Entry[] };

  /**
   * Push one table's outbox entries: deletions first (frees assignment (category, month) slots). Null, and nothing is sent, when a
   * restore replaced the rows after `entries` were read: they would go out in the wrong order.
   */
  async function pushTable(table: TableName, entries: Entry[], restore: string | null, held: Held): Promise<number | null> {
    const { rows, restore: restoreNow } = await readRowsToPush(db, table, entries.map((e) => e.rowId));
    if (restoreNow !== restore) return null;
    const byId = new Map(rows.map((r) => [r.id as string, r]));
    let toClear: Entry[] = [];
    for (const e of entries) {
      const row = byId.get(e.rowId);
      if (!row) {
        toClear.push(e); // nothing to push (cannot happen: rows are written with their entry)
        continue;
      }
      // The row may be newer than the entry (edited since readOutbox; the entry then carries
      // the newer version too) or re-stamped by applyRemote (entry keeps the old version).
      // Either stored version is covered by pushing the row as it is now.
      toClear.push({ table, rowId: e.rowId, updatedAt: row.updatedAt });
      if (isoMs(e.updatedAt) <= isoMs(row.updatedAt) && e.updatedAt !== row.updatedAt)
        toClear.push(e);
    }
    // A set-up that failed and was tried again leaves another row in `budgets`, which nothing reads. The server refuses it, and
    // with it the whole push, so no sync would ever end cleanly.
    const mine = table === 'budgets' ? rows.filter((r) => r.id === deps.budgetId) : rows;
    const deleted = mine.filter((r) => r.deleted);
    const live = mine.filter((r) => !r.deleted);
    for (const part of [deleted, live]) {
      if (!part.length) continue;
      const { rejectedNewer } = await ask((stop) => remote.push(table, part, stop));
      if (!rejectedNewer.length) continue;
      if (table !== 'scheduled_transactions') {
        await applyRemote(db, table, rejectedNewer, { accept: acceptRemote });
      } else if (restore !== null) {
        // The server has no schedule of the restore yet, so the other device changed the old one, for example by entering what
        // that one had due. With that count, payments that the restore has still to come would never be entered.
        await outdo(db, table, rejectedNewer);
      } else {
        // Stored with the pulled ones, after the payments. Until then the entries stay, so that a cut loses nothing.
        const ids = new Set(rejectedNewer.map((r) => r.id));
        held.rows.push(...rejectedNewer);
        held.entries.push(...toClear.filter((e) => ids.has(e.rowId)));
        toClear = toClear.filter((e) => !ids.has(e.rowId));
      }
    }
    await clearOutbox(db, toClear);
    return mine.length;
  }

  async function pushOutbox(errors: unknown[], held: Held): Promise<number> {
    let pushed = 0;
    let budgetChecked = false;
    let assignmentRetried = false;
    const failed = new Set<string>();
    let done = new Set<string>();

    /** 'again': the outbox must be read again before anything else is sent. */
    async function send(table: TableName, entries: Entry[], restore: string | null): Promise<'sent' | 'refused' | 'again'> {
      if (!budgetChecked) {
        await ensureBudget();
        budgetChecked = true;
      }
      try {
        const n = await pushTable(table, entries, restore, held);
        if (n === null) return 'again';
        pushed += n;
        for (const e of entries) done.add(keyOf(e));
        if (table === 'assignments') assignmentCursorReset = false;
        return 'sent';
      } catch (e) {
        // Offline: abort the run (nothing else will get through either).
        if (isNetworkError(e)) throw e;
        const collision = table === 'assignments' && isUniqueViolation(e);
        if (collision && !assignmentRetried) {
          // Another device holds this (category, month) under a different id: pull it
          // (applyRemote resolves the collision, queueing a deletion if we win), then retry.
          assignmentRetried = true;
          await pullTable('assignments');
          done = new Set();
          return 'again';
        }
        // A rejected row (constraint, RLS, schema drift) must not block the other tables or
        // the pull: park this table's entries for this run and report 'error'. They stay
        // queued and are retried next sync; pulling meanwhile is safe (accept keeps newer
        // local rows).
        for (const x of entries) failed.add(keyOf(x));
        errors.push(e);
        if (collision && !assignmentCursorReset) {
          // The conflicting server row may lie behind our cursor with a stale local copy:
          // make the next sync re-pull all assignments (once, until assignments push again).
          assignmentCursorReset = true;
          await setSetting(db, 'sync.cursor.assignments', '');
        }
        return 'refused';
      }
    }

    /** After a restore. A stage goes out only when the server took all of the one before. */
    async function sendStages({ restore, stages }: { restore: string; stages: Entry[][] }): Promise<'sent' | 'refused' | 'again'> {
      for (const stage of stages) {
        let isRefused = stage.some((e) => failed.has(keyOf(e)));
        const waiting = stage.filter((e) => !failed.has(keyOf(e)) && !done.has(keyOf(e)));
        for (let from = 0; from < waiting.length; ) {
          const { table } = waiting[from];
          let to = from;
          while (to < waiting.length && to < from + PUSH_BATCH && waiting[to].table === table) to++;
          const result = await send(table as TableName, waiting.slice(from, to), restore);
          if (result === 'again') return 'again';
          if (result === 'refused') isRefused = true;
          from = to;
        }
        if (isRefused) return 'refused';
      }
      return 'sent';
    }

    for (;;) {
      const upload = await readUpload(db, PUSH_BATCH + failed.size + held.entries.length);
      if (upload.restore !== null) {
        if (!upload.stages.some((stage) => stage.some((e) => !done.has(keyOf(e)) && !failed.has(keyOf(e))))) return pushed;
        if ((await sendStages(upload)) === 'refused') return pushed;
        continue; // until nothing is left, which also ends the wait for the restore
      }
      const batch = upload.batch.filter((e) => !failed.has(keyOf(e)));
      if (!batch.some((e) => !done.has(keyOf(e)))) return pushed;
      for (const table of SYNC_ORDER) {
        const entries = batch.filter((e) => e.table === table);
        if (entries.length && (await send(table, entries, null)) === 'again') break;
      }
    }
  }

  // ---- run

  async function run(): Promise<SyncResult> {
    ending = new AbortController();
    setStatus('syncing');
    const errors: unknown[] = [];
    let pushed = 0;
    let pulled = 0;
    try {
      const held: Held = { rows: [], entries: [] };
      pushed = await pushOutbox(errors, held);
      // Schedules are asked for first and stored last. Whatever a stored one counts, or no longer counts, was on the server
      // before it, so it is here before it as well; when the run is cut off, they are not stored.
      const schedules = pullTables.includes('scheduled_transactions') ? await fetchTable('scheduled_transactions') : null;
      for (const table of pullTables) if (table !== 'scheduled_transactions') pulled += await pullTable(table);
      const rows = [...held.rows, ...(schedules?.rows ?? [])];
      // Not while this device's own restore waits: its schedules have to win over what others made of the old ones (see pushTable).
      if (!rows.length || !(await isRestoreWaiting(db))) {
        if (rows.length) await applyRemote(db, 'scheduled_transactions', rows, { accept: acceptRemote });
        if (schedules && schedules.cursor !== null) await setSetting(db, 'sync.cursor.scheduled_transactions', schedules.cursor);
        if (held.entries.length) await clearOutbox(db, held.entries);
        pulled += schedules?.rows.length ?? 0;
      }
    } catch (e) {
      errors.unshift(e);
    }
    if (errors.length) {
      lastError = errors[0];
      const s: SyncStatus = isNetworkError(errors[0]) ? 'offline' : 'error';
      setStatus(s);
      return { status: s, pushed, pulled, error: errors[0] };
    }
    lastError = null;
    lastSyncedAt = new Date().toISOString();
    setStatus('idle');
    return { status: 'idle', pushed, pulled };
  }

  function syncNow(): Promise<SyncResult> {
    if (inflight) return inflight;
    const p = run().finally(() => {
      inflight = null;
    });
    inflight = p;
    // Local writes during a sync are ignored by the onChange hook (it cannot tell them from
    // applyRemote's notifications); anything they queued is picked up here.
    p.then(async (r) => {
      if (!started || r.status !== 'idle') return;
      if ((await readOutbox(db, 1)).length) schedule();
    }).catch(() => undefined);
    return p;
  }

  const kick = () => {
    syncNow().catch(() => undefined);
  };

  function schedule() {
    if (!started) return;
    if (debounce) clearTimeout(debounce);
    debounce = setTimeout(() => {
      debounce = null;
      kick();
    }, DEBOUNCE_MS);
  }

  function start() {
    if (started) return;
    started = true;
    unsubs.push(
      repo.onChange(() => {
        if (inflight) return; // applyRemote during a sync (local writes: see syncNow)
        schedule();
      }),
    );
    if (appState) {
      const sub = appState.addEventListener('change', (s) => {
        if (s === 'active') kick();
      });
      unsubs.push(() => sub.remove());
    }
    interval = setInterval(kick, INTERVAL_MS);
    kick();
  }

  function stop() {
    started = false;
    ending.abort();
    for (const u of unsubs) u();
    unsubs = [];
    if (debounce) clearTimeout(debounce);
    if (interval) clearInterval(interval);
    debounce = null;
    interval = null;
  }

  return {
    syncNow,
    start,
    stop,
    status$: {
      subscribe(cb) {
        listeners.add(cb);
        cb(status);
        return () => {
          listeners.delete(cb);
        };
      },
    },
    get status() {
      return status;
    },
    get lastError() {
      return lastError;
    },
    get lastSyncedAt() {
      return lastSyncedAt;
    },
  };
}
