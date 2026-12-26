import type { SupabaseClient } from '@supabase/supabase-js';
import { createSupabaseRepository } from '../../src/data/supabaseRepository';

type Row = Record<string, any>;

/**
 * The web's own repository on a server that is nothing but maps, for tests of screens. What commit_changes really does is tested on Postgres
 * (tests/data/commitChanges.test.ts, webActions.test.ts). `repo` is the device under test, with `line` for its requests; `store` is another.
 */
export function webStore(budgetId = 'b1') {
  const tables = new Map<string, Map<string, Row>>();
  const rowsOf = (t: string) => tables.get(t) ?? tables.set(t, new Map()).get(t)!;
  const ms = (r?: Row) => (r ? Date.parse(r.updated_at) : null);

  function commit({ p_expected, p_writes }: Row): string | null {
    const isAsRead =
      Object.entries(p_expected.rows as Row).every(([t, rows]) => Object.entries(rows as Row).every(([id, at]) => ms(rowsOf(t).get(id)) === at)) &&
      (p_expected.sets as Row[]).every(({ table, where, count, sum }) => {
        const found = [...rowsOf(table).values()].filter((r) => !r.deleted && Object.entries(where as Row).every(([k, vs]) => vs.includes(r[k] === null ? null : String(r[k]))));
        return found.length === count && String(found.reduce((n, r) => n + ms(r)!, 0)) === sum;
      });
    const writes = (p_writes as Row[]).flatMap(({ table, rows }) => (rows as Row[]).map((row) => ({ table, row })));
    if (!isAsRead) {
      const isThere = ({ table, row }: Row) => Object.entries(row).every(([k, v]) => JSON.stringify(rowsOf(table).get(row.id)?.[k]) === JSON.stringify(v));
      if (writes.some(({ table, row }) => (ms(rowsOf(table).get(row.id)) ?? 0) < ms(row)!)) return 'W0001';
      return writes.some(isThere) ? null : 'W0002';
    }
    for (const { table, row } of writes) rowsOf(table).set(row.id, { ...rowsOf(table).get(row.id), ...row });
    return null;
  }

  const line = {
    /** Requests since the last mend(). */
    n: 0,
    /** Commits since then. */
    commits: 0,
    /** All requests fail. */
    isDown: false,
    /** What happens to the next commit, and then to every request: `unsent` never arrives; the answer of `unheard` is lost. */
    lose: null as 'unsent' | 'unheard' | null,
    /** The next commits are answered with this. */
    refusal: null as { message: string; code?: string; status: number } | null,
    /** Commits wait for this. */
    held: null as Promise<void> | null,
    /** Called before each commit. */
    before: null as (() => Promise<unknown>) | null,
    mend: () => void Object.assign(line, { n: 0, commits: 0, isDown: false, lose: null, refusal: null, held: null, before: null }),
  };
  const OFFLINE = { data: null, error: { message: 'TypeError: Failed to fetch' }, status: 0 };

  const client = (isHealthy: boolean) =>
    ({
      rpc: async (_name: string, args: Row) => {
        if (!isHealthy) {
          line.n++;
          line.commits++;
          await line.held;
          await line.before?.();
          if (line.isDown) return OFFLINE;
          if (line.refusal) return { data: null, error: line.refusal, status: line.refusal.status };
        }
        const { lose } = line;
        if (!isHealthy && lose) line.isDown = true;
        if (!isHealthy && lose === 'unsent') return OFFLINE;
        const code = commit(JSON.parse(JSON.stringify(args)));
        if (!isHealthy && lose) return OFFLINE;
        return code ? { data: null, error: { message: 'changed', code }, status: 400 } : { data: null, error: null, status: 200 };
      },
      from: (table: string) => ({
        select: () => {
          const conds: ((r: Row) => boolean)[] = [];
          const found = () => [...rowsOf(table).values()].filter((r) => conds.every((c) => c(r))).sort((a, b) => (a.id < b.id ? -1 : 1)).map((r) => ({ ...r }));
          const answer = async (data: () => unknown) => {
            if (!isHealthy) line.n++;
            return !isHealthy && line.isDown ? OFFLINE : { data: data(), error: null, status: 200 };
          };
          const q: any = {
            eq: (c: string, v: unknown) => (conds.push((r) => r[c] === v), q),
            in: (c: string, vs: unknown[]) => (conds.push((r) => vs.includes(r[c])), q),
            is: (c: string, v: unknown) => (conds.push((r) => r[c] === v), q),
            or: () => (conds.push((r) => !r.deleted || r.flag !== 'undone'), q),
            order: () => q,
            range: (from: number, to: number) => answer(() => found().slice(from, to + 1)),
            maybeSingle: () => answer(() => found()[0] ?? null),
            then: (done: never, fail: never) => answer(found).then(done, fail),
          };
          return q;
        },
      }),
    }) as unknown as SupabaseClient;
  return { repo: createSupabaseRepository(client(false), budgetId), store: createSupabaseRepository(client(true), budgetId), line };
}
