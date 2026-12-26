import { uuidv7 } from 'uuidv7';
import { type Change, type ExistingOpts, isoMs, type Repository, type TableName, UNDONE_FLAG, type UpsertInput } from './repository';
import { defaultsOf } from './schema';

// One transaction of the web, as it is until its end: what was read of the server, and what will be written there. All of that goes up in one
// call of commit_changes (supabase/migrations/0005), which refuses it when something is not as it was read.

export type Row = Record<string, any>;
/** For each column the values that it may have. */
export type Where = Record<string, unknown[]>;
export type Reader = {
  /** The rows with these ids, deleted ones too. */
  byIds(table: TableName, ids: string[]): Promise<Row[]>;
  /** The live rows with these values. */
  live(table: TableName, where: Where): Promise<Row[]>;
};
/** The arguments of commit_changes, which the migration describes. */
export type Call = { p_budget_id: string; p_expected: { rows: Record<string, Record<string, number | null>>; sets: Row[] }; p_writes: { table: TableName; is_new: boolean; rows: Row[] }[] };

/** Two readings of a row differ, so what was read doesn't belong to one moment. */
export class ReadTwoWays extends Error {}

export const toSnake = (k: string) => k.replace(/[A-Z]/g, (c) => `_${c.toLowerCase()}`);
const toDb = (row: Row): Row => Object.fromEntries(Object.entries(row).map(([k, v]) => [toSnake(k), v]));

/** `was`: as the server has it, null when it doesn't. `now`: another object once it is written here. `isAsked`: read by its id. */
type Held = { was: Row | null; now: Row | null; isAsked: boolean };
type Found = { table: TableName; where: Where; count: number; sum: bigint };

const matches = (row: Row, where: Where) => Object.entries(where).every(([k, values]) => values.includes(row[k] ?? null));

export function openTransaction(read: Reader, budgetId: string, stamp: (...past: (string | undefined)[]) => string) {
  const held = new Map<TableName, Map<string, Held>>();
  const sets = new Map<string, Found>();
  const touched = new Set<TableName>();
  const rowsOf = (table: TableName) => {
    let rows = held.get(table);
    if (!rows) held.set(table, (rows = new Map()));
    return rows;
  };

  function hold(table: TableName, id: string, row: Row | null, isAsked: boolean): void {
    const before = rowsOf(table).get(id);
    if (!before) return void rowsOf(table).set(id, { was: row, now: row, isAsked });
    if (before.was?.updatedAt !== row?.updatedAt) throw new ReadTwoWays();
    before.isAsked ||= isAsked;
  }
  async function byIds(table: TableName, ids: string[]): Promise<Held[]> {
    const unknown = [...new Set(ids)].filter((id) => !rowsOf(table).has(id));
    const rows = new Map((unknown.length ? await read.byIds(table, unknown) : []).map((r) => [r.id as string, r]));
    for (const id of unknown) hold(table, id, rows.get(id) ?? null, true);
    return ids.map((id) => {
      const h = rowsOf(table).get(id)!;
      h.isAsked = true;
      return h;
    });
  }
  async function find(table: TableName, where: Where): Promise<Row[]> {
    const key = JSON.stringify([table, where]);
    if (!sets.has(key) && Object.values(where).every((values) => values.length)) {
      const rows = await read.live(table, where);
      const ids = new Set(rows.map((r) => r.id));
      // One that was read before belongs to them as well.
      for (const { was } of rowsOf(table).values()) if (was && !was.deleted && matches(was, where) && !ids.has(was.id)) throw new ReadTwoWays();
      for (const r of rows) hold(table, r.id, r, false);
      sets.set(key, { table, where, count: rows.length, sum: rows.reduce((sum, r) => sum + BigInt(isoMs(r.updatedAt)), BigInt(0)) });
    }
    return [...rowsOf(table).values()].flatMap(({ now }) => (now && !now.deleted && matches(now, where) ? [{ ...now }] : []));
  }
  /** `at`: when it is one time for many rows. */
  function put(table: TableName, h: Held, values: Row, at?: string): void {
    h.now = { ...h.now, ...values, updatedAt: at ?? stamp(h.was?.updatedAt, h.now?.updatedAt) };
    touched.add(table);
  }
  /** One time for all of them, past every one that they have. */
  function putAll(table: TableName, rows: Held[], values: Row): void {
    touched.add(table);
    if (!rows.length) return;
    const at = stamp(...rows.flatMap((h) => [h.was?.updatedAt, h.now?.updatedAt]));
    for (const h of rows) put(table, h, values, at);
  }

  const repo: Repository = {
    list: <T>(table: TableName, where: Partial<T> = {}) =>
      find(table, Object.fromEntries(Object.entries(where).flatMap(([k, v]) => (v === undefined ? [] : [[k, [v]]])))) as Promise<T[]>,

    async listIn<T>(table: TableName, column: keyof T & string, values: string[]): Promise<T[]> {
      const wanted = [...new Set(values)].sort();
      if (column !== 'id') return (await find(table, { [column]: wanted })) as T[];
      return (await byIds(table, wanted)).flatMap(({ now }) => (now && !now.deleted ? [{ ...now } as T] : []));
    },

    async get<T>(table: TableName, id: string): Promise<T | null> {
      const [{ now }] = await byIds(table, [id]);
      return now && !now.deleted ? ({ ...now } as T) : null;
    },

    async getIncludingDeleted<T>(table: TableName, id: string): Promise<T | null> {
      const [{ now }] = await byIds(table, [id]);
      return now && ({ ...now } as T);
    },

    async existingIds(table: TableName, ids: string[], opts?: ExistingOpts): Promise<Set<string>> {
      const rows = await byIds(table, ids);
      return new Set(rows.flatMap(({ now }) => (now && !(opts?.butUndone && now.deleted && now.flag === UNDONE_FLAG) ? [now.id as string] : [])));
    },

    upsert: async <T>(table: TableName, row: UpsertInput<T>) => (await repo.upsertMany<T>(table, [row]))[0],

    async upsertMany<T>(table: TableName, input: UpsertInput<T>[]): Promise<T[]> {
      if (!input.length) return [];
      const given = input.map((row) => Object.fromEntries(Object.entries(row).filter(([, v]) => v !== undefined)) as Row);
      const placeOf = (r: Row) => `${r.categoryId}|${r.month}`;
      // One live row for a category and month: a write replaces it.
      const placed = new Map<string, string>();
      if (table === 'assignments') {
        for (const { now } of rowsOf(table).values()) if (now && !now.deleted) placed.set(placeOf(now), now.id);
        const unknown = new Set(given.flatMap((r) => (placed.has(placeOf(r)) ? [] : [r.categoryId])));
        if (unknown.size) for (const r of await find(table, { categoryId: [...unknown].sort() })) placed.set(placeOf(r), r.id);
      }
      const ids = given.map((r) => {
        if (table === 'budgets') return budgetId;
        if (table !== 'assignments') return (r.id as string) ?? uuidv7();
        const id = placed.get(placeOf(r)) ?? r.id ?? uuidv7();
        placed.set(placeOf(r), id);
        return id;
      });
      // Only an id that the caller chose can be there already.
      ids.forEach((id, i) => given[i].id === undefined && table !== 'budgets' && !rowsOf(table).has(id) && hold(table, id, null, true));
      const rows = await byIds(table, ids);
      return rows.map((h, i) => {
        put(table, h, { ...(h.now ? {} : defaultsOf(table)), ...given[i], id: ids[i], budgetId, deleted: false });
        return { ...h.now } as T;
      });
    },

    softDelete: (table, id) => repo.softDeleteMany(table, [id]),

    async softDeleteMany(table: TableName, ids: string[]): Promise<void> {
      if (ids.length) putAll(table, (await byIds(table, [...new Set(ids)])).filter((h) => h.now), { deleted: true });
    },

    async updateMany<T>(table: TableName, ids: string[], values: Partial<T>): Promise<void> {
      if (ids.length) putAll(table, (await byIds(table, [...new Set(ids)])).filter((h) => h.now && !h.now.deleted), values);
    },

    transaction: (fn) => fn(repo), // it joins this one
    onChange: () => {
      throw new Error('Inside a transaction nothing is announced');
    },
  };

  const isSame = (a: unknown, b: unknown) => a === b || JSON.stringify(a ?? null) === JSON.stringify(b ?? null);

  return {
    repo,
    touched,
    changes: (): Change[] => [...held].flatMap(([table, rows]) => [...rows.values()].flatMap(({ was, now }) => (now && now !== was ? [{ table, was, now }] : []))),

    /** Null when nothing is to be written. */
    call(): Call | null {
      // Two devices can do the same in the same millisecond. commit_changes knows a call that it has done already by the times in it, so by
      // chance they differ in their microseconds, which only the server keeps: every device reads times in milliseconds.
      const micros = String(Math.floor(Math.random() * 1000)).padStart(3, '0');
      const writes = new Map<string, Call['p_writes'][0]>();
      const expected: Call['p_expected']['rows'] = {};
      for (const [table, rows] of held)
        for (const [id, { was, now, isAsked }] of rows) {
          const isWritten = now !== null && now !== was;
          if (isAsked || isWritten) (expected[table] ??= {})[id] = was && isoMs(was.updatedAt);
          if (!isWritten) continue;
          // Of a stored row only what changes.
          const row = toDb(was ? Object.fromEntries(Object.entries(now).filter(([k, v]) => k === 'id' || k === 'updatedAt' || !isSame(v, was[k]))) : now);
          row.updated_at = row.updated_at.replace('Z', `${micros}Z`);
          const key = JSON.stringify([table, !was, row.deleted, Object.keys(row).sort()]);
          if (!writes.has(key)) writes.set(key, { table, is_new: !was, rows: [] });
          writes.get(key)!.rows.push(row);
        }
      if (!writes.size) return null;
      // First what goes: a new row can take its place in the index of the assignments.
      const rank = ({ is_new, rows }: Call['p_writes'][0]) => (is_new ? 2 : rows[0].deleted ? 0 : 1);
      return {
        p_budget_id: budgetId,
        p_expected: {
          rows: expected,
          sets: [...sets.values()].map(({ table, where, count, sum }) => ({
            table,
            where: Object.fromEntries(Object.entries(where).map(([k, values]) => [toSnake(k), values.map((v) => (v === null ? null : String(v)))])),
            count,
            sum: String(sum),
          })),
        },
        p_writes: [...writes.values()].sort((a, b) => rank(a) - rank(b)),
      };
    },
  };
}
