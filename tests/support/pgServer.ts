import Database from 'better-sqlite3';
import type { SupabaseClient } from '@supabase/supabase-js';
import { drizzle } from 'drizzle-orm/better-sqlite3';
import { migrate } from 'drizzle-orm/better-sqlite3/migrator';
import { readdirSync, readFileSync } from 'fs';
import { ALL_TABLES, type TableName } from '../../src/data/repository';
import { createServices } from '../../src/data/services';
import { createSqliteRepository, type Db, setSetting } from '../../src/data/sqliteRepository';
import { fromDb } from '../../src/data/supabaseRepository';
import { createSyncEngine, supabaseRemote } from '../../src/data/sync/syncEngine';
import { rateGetter } from '../../src/domain/rates';
import type { RateEntry } from '../../src/domain/types';
import { startPglite } from './pglite';
import { STORAGE_SCHEMA } from './storageSchema';
import { storageServer } from './storageServer';

export const USER = '01900000-0000-7000-8000-00000000000a';
type Row = Record<string, any>;

/**
 * Postgres with the real migrations, behind the part of the Supabase client that sync and the web's repository use. Every request runs as the
 * signed-in user, so the row-level security counts as well.
 */
export async function pgServer() {
  const pg = startPglite();
  await pg.exec(`create schema auth; create table auth.users (id uuid primary key);
    create function auth.uid() returns uuid language sql stable as $$ select nullif(current_setting('request.jwt.claim.sub', true), '')::uuid $$;
    create role authenticated; create role anon; grant usage on schema auth, public to authenticated, anon;`);
  await pg.exec(STORAGE_SCHEMA);
  for (const f of readdirSync('supabase/migrations').sort()) await pg.exec(readFileSync(`supabase/migrations/${f}`, 'utf8'));
  await pg.query('insert into auth.users (id) values ($1)', [USER]);
  await pg.save();

  const run = async (sql: string, params: unknown[] = []) => {
    try {
      return { data: (await pg.query<{ j: any }>(sql, params)).rows[0]?.j ?? null, error: null };
    } catch (e) {
      return { data: null, error: { message: (e as Error).message, code: (e as { code?: string }).code }, status: 400 };
    }
  };
  const storage = storageServer(pg);

  /** A device's way to the server: a client, and what happens to its requests. */
  function connect() {
    const net = {
      /** The requests of the web's repository since the last `net.reset()`: reads, and calls of commit_changes. */
      asked: [] as ('read' | 'commit')[],
      /** Called before each of them; `n` counts from 1. */
      before: async (_n: number, _kind: 'read' | 'commit'): Promise<unknown> => undefined,
      /** Called when the server has done it, before the answer. */
      after: async (_n: number, _kind: 'read' | 'commit'): Promise<unknown> => undefined,
      /** `unsent`: it never arrives. `unheard`: its answer is lost. A number stands for an answer with this status, which says that nothing is written. */
      fate: (_n: number, _kind: 'read' | 'commit'): 'unsent' | 'unheard' | number | null => null,
      /** Requests that write rows, from the last `net.reset()`. */
      pushes: [] as { table: string; rows: Row[] }[],
      /** What the server said to the pushes that it refused. */
      refused: [] as string[],
      /** The connection is lost when this many more pushes went through. */
      pushesLeft: Infinity,
      /** The same for requests that read. */
      pullsLeft: Infinity,
      pulls: [] as string[],
      /** A push that this returns a message for is refused, as by a server in trouble. */
      refuse: (_table: string, _rows: Row[]): string | null => null,
      /** A push that this is true for is stored, but its answer is lost. */
      loseAnswer: (_table: string, _rows: Row[]): boolean => false,
      /** Called before each push. */
      onPush: async () => {},
      reset() {
        net.asked = [];
        net.before = async () => undefined;
        net.after = async () => undefined;
        net.fate = () => null;
        net.pushes = [];
        net.refused = [];
        net.pushesLeft = Infinity;
        net.pullsLeft = Infinity;
        net.pulls = [];
        net.refuse = () => null;
        net.loseAnswer = () => false;
        net.onPush = async () => {};
      },
    };
    const OFFLINE = { data: null, error: { message: 'TypeError: Network request failed' }, status: 0 };
    /** A request of the web's repository. */
    async function ask(kind: 'read' | 'commit', work: () => ReturnType<typeof run>) {
      const n = net.asked.push(kind);
      await net.before(n, kind);
      const fate = net.fate(n, kind);
      if (fate === 'unsent') return OFFLINE;
      if (typeof fate === 'number') return { data: null, error: { message: 'canceling statement due to statement timeout', code: '57014' }, status: fate };
      const res = await work();
      await net.after(n, kind);
      return fate === 'unheard' ? OFFLINE : res;
    }

    /** A request that writes. */
    async function push(table: string, rows: Row[], sql: string, json: unknown) {
      await net.onPush();
      if (net.pushesLeft <= 0) return OFFLINE;
      net.pushesLeft--;
      const refusal = net.refuse(table, rows);
      if (refusal) return { data: null, error: { message: refusal, code: '57014' }, status: 500 };
      net.pushes.push({ table, rows });
      const res = await run(sql, [JSON.stringify(json)]);
      if (res.error) net.refused.push(`${table}: ${res.error.message}`);
      return net.loseAnswer(table, rows) ? OFFLINE : res;
    }

    const client = {
      storage: storage.client,
      auth: { getSession: async () => ({ data: { session: { user: { id: USER } } }, error: null }) },
      rpc: (name: string, args: Row) => {
        if (name === 'commit_changes')
          return ask('commit', () => run('select commit_changes($1, $2::jsonb, $3::jsonb) as j', [args.p_budget_id, JSON.stringify(args.p_expected), JSON.stringify(args.p_writes)]));
        const answer = run(`select ${name}($1, $2) as j`, [args.p_id, args.p_name]);
        return Object.assign(answer, { abortSignal: () => answer });
      },
      from: (table: string) => ({
        upsert: (given: Row | Row[]) => {
          const rows = Array.isArray(given) ? given : [given];
          const cols = Object.keys(rows[0]);
          const send = () =>
            push(
              table,
              rows,
              `with r as (insert into ${table} (${cols}) select ${cols} from json_populate_recordset(null::${table}, $1)
                 on conflict (id) do update set ${cols.map((c) => `${c} = excluded.${c}`)} returning *) select coalesce(json_agg(r), '[]') as j from r`,
              rows,
            );
          const q: any = {
            abortSignal: () => q,
            select: () => q,
            single: async () => {
              const res = await send();
              return res.error ? res : { ...res, data: (res.data as Row[])[0] };
            },
            then: (done: (r: unknown) => void, fail: (e: unknown) => void) => send().then(done, fail),
          };
          return q;
        },
        select: () => {
          const conds: string[] = [];
          const q: any = {
            abortSignal: () => q,
            eq: (c: string, v: string) => (conds.push(`${c} = '${v}'`), q),
            gt: (c: string, v: string) => (conds.push(`${c} > '${v}'`), q),
            in: (c: string, ids: string[]) => (conds.push(`${c} in (${ids.map((i) => `'${i}'`)})`), q),
            // Without a limit: as the web asks.
            then: (done: (r: unknown) => void) => void ask('read', () => run(`select coalesce(json_agg(t), '[]') as j from (select * from ${table} where ${conds.join(' and ')}) t`)).then(done),
            or: (s: string) => {
              if (!s.startsWith('server_updated_at')) {
                const parts = s.split(',').map((x) => x.split('.'));
                conds.push(`(${parts.map(([c, op, v]) => (op === 'is' ? `${c} is ${v}` : `${c} ${op === 'eq' ? '=' : '<>'} '${v}'`)).join(' or ')})`);
                return q;
              }
              const [, ts, id] = /^server_updated_at\.gt\."([^"]+)",.*id\.gt\.([0-9a-f-]+)\)$/.exec(s)!;
              conds.push(`(server_updated_at, id) > ('${ts}', '${id}')`);
              return q;
            },
            is: (c: string) => (conds.push(`${c} is null`), q),
            order: () => q,
            range: (from: number, to: number) =>
              ask('read', () => run(`select coalesce(json_agg(t), '[]') as j from (select * from ${table} where ${conds.join(' and ')} order by id offset ${from} limit ${to - from + 1}) t`)),
            maybeSingle: () => ask('read', () => run(`select row_to_json(t) as j from ${table} t where ${conds.join(' and ')}`)),
            limit: async (n: number) => {
              if (net.pullsLeft <= 0) return OFFLINE;
              net.pullsLeft--;
              net.pulls.push(table);
              return run(`select coalesce(json_agg(t), '[]') as j from (select * from ${table} where ${conds.join(' and ')} order by server_updated_at, id limit ${n}) t`);
            },
          };
          return q;
        },
      }),
    } as unknown as SupabaseClient;
    return { client, net };
  }
  const first = connect();

  return {
    pg,
    ...first,
    /** Another device's own line. */
    connect,
    /** The files, and what happens to requests about them. */
    storage,
    /** An empty server, with nothing but the user. */
    async restart() {
      await pg.restore();
      await pg.exec('grant usage on schema auth, public to authenticated');
      await pg.query(`select set_config('request.jwt.claim.sub', $1, false)`, [USER]);
      await pg.exec('set role authenticated');
      first.net.reset();
      storage.reset();
    },
    /** The rows as the server has them, deleted ones too. */
    async rows(table: TableName): Promise<Row[]> {
      const { data, error } = await run(`select coalesce(json_agg(t), '[]') as j from ${table} t`);
      if (error) throw new Error(error.message);
      return (data as Row[]).map((r) => fromDb<Row>(r));
    },
    close: () => pg.close(),
  };
}
export type PgServer = Awaited<ReturnType<typeof pgServer>>;

/** A phone: its database, services, and a sync engine to the server. */
export async function phone(server: Pick<PgServer, 'client'> | null, budgetId: string, open: () => InstanceType<typeof Database> = () => new Database(':memory:')) {
  const sqlite = open();
  const db = drizzle(sqlite) as unknown as Db;
  migrate(db as any, { migrationsFolder: './drizzle' });
  await setSetting(db, 'budget.id', budgetId);
  const repo = createSqliteRepository(db, budgetId);
  const rates = { current: [] as RateEntry[] };
  const services = createServices(repo, rateGetter(rates));
  const engine = server && createSyncEngine({ db, repo, remote: supabaseRemote(server.client, budgetId), budgetId });
  return { sqlite, db, repo, services, rates, engine, sync: async () => (engine ? engine.syncNow() : null) };
}
export type Phone = Awaited<ReturnType<typeof phone>>;

/** The live rows by table, in the order of their ids and without the columns of sync. An assignment is known by its place. */
export async function contentOf(list: (t: TableName) => Promise<Row[]>): Promise<Record<string, Row[]>> {
  const out: Record<string, Row[]> = {};
  for (const t of ALL_TABLES) {
    const rows = (await list(t)).filter((r) => !r.deleted);
    out[t] = rows
      .map(({ updatedAt: _u, deleted: _d, ...r }) => (t === 'assignments' ? { ...r, id: `${r.categoryId}|${r.month}` } : r))
      .map((r) => Object.fromEntries(Object.entries(r).sort(([a], [b]) => (a < b ? -1 : 1))))
      .sort((a: Row, b: Row) => (a.id < b.id ? -1 : 1));
  }
  return out;
}
