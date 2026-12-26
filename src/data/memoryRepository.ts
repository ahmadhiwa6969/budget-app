import { getTableColumns } from 'drizzle-orm';
import { uuidv7 } from 'uuidv7';
import { type ExistingOpts, isoMs, type Repository, type TableName, UNDONE_FLAG, type UpsertInput } from './repository';
import { tables } from './schema';

// In-memory Repository with the same semantics as sqliteRepository (the reference): stamped,
// strictly increasing updatedAt; one live assignment per (category, month); soft deletes hidden
// from list/get; atomic, serialized transactions; onChange once per touched table after commit.
// Used by the web smoke test (EXPO_PUBLIC_FAKE_REPO, see src/features/fakeRepo.ts). No sync/outbox.

type Row = Record<string, any>;
type Store = Map<TableName, Map<string, Row>>;

/** Rows hold JSON values only (the target column is JSON): a JSON round trip is a deep copy. */
const copy = <T>(v: T): T => JSON.parse(JSON.stringify(v));

/** Column defaults as SQLite applies them: the schema default, else null. */
const defaultsCache = new Map<TableName, Row>();
function defaultsOf(table: TableName): Row {
  let d = defaultsCache.get(table);
  if (!d) {
    d = {};
    for (const [key, col] of Object.entries(getTableColumns(tables[table]))) d[key] = col.hasDefault ? col.default : null;
    defaultsCache.set(table, d);
  }
  return d;
}

const matches = (row: Row, where: Row) =>
  Object.entries(where).every(([k, v]) => v === undefined || (v === null ? row[k] == null : row[k] === v));

export function createMemoryRepository(budgetId: string): Repository {
  let committed: Store = new Map();
  const listeners = new Set<(t: TableName) => void>();
  let lock: Promise<unknown> = Promise.resolve();
  let lastStamp = 0;

  /** Strictly increasing, and past the row's stored updatedAt (see Repository.upsert). */
  const stamp = (stored?: string | null) => {
    lastStamp = Math.max(Date.now(), lastStamp + 1, isoMs(stored) + 1);
    return new Date(lastStamp).toISOString();
  };

  /** A repository over `store`; `touched` is set inside a transaction (writes then join it). */
  function makeRepo(getStore: () => Store, touched: Set<TableName> | null): Repository {
    const rows = (table: TableName, create = false): Map<string, Row> => {
      const store = getStore();
      let t = store.get(table);
      if (!t) {
        t = new Map();
        if (create) store.set(table, t);
      }
      return t;
    };
    const live = (table: TableName) =>
      [...rows(table).values()].filter((r) => !r.deleted && (table === 'budgets' || r.budgetId === budgetId));

    const repo: Repository = {
      async list<T>(table: TableName, where?: Partial<T>): Promise<T[]> {
        return copy(live(table).filter((r) => matches(r, (where ?? {}) as Row))) as T[];
      },

      async listIn<T>(table: TableName, column: keyof T & string, values: string[]): Promise<T[]> {
        const wanted = new Set(values);
        return copy(live(table).filter((r) => wanted.has(r[column]))) as T[];
      },

      async get<T>(table: TableName, id: string): Promise<T | null> {
        const r = rows(table).get(id);
        return r && !r.deleted ? (copy(r) as T) : null;
      },

      async getIncludingDeleted<T>(table: TableName, id: string): Promise<T | null> {
        const r = rows(table).get(id);
        return r && (table === 'budgets' || r.budgetId === budgetId) ? (copy(r) as T) : null;
      },

      async existingIds(table: TableName, ids: string[], opts?: ExistingOpts): Promise<Set<string>> {
        const t = rows(table);
        const stored = (id: string) => {
          const r = t.get(id);
          if (r === undefined || (opts?.butUndone && r.deleted && r.flag === UNDONE_FLAG)) return false;
          return table === 'budgets' || r.budgetId === budgetId;
        };
        return new Set(ids.filter(stored));
      },

      async upsert<T>(table: TableName, row: UpsertInput<T>): Promise<T> {
        if (!touched) return repo.transaction((tx) => tx.upsert<T>(table, row));
        const input = copy(row) as Row;
        let id: string = input.id ?? uuidv7();
        if (table === 'budgets') id = budgetId;
        if (table === 'assignments') {
          // One live row per (category, month): reuse its id so the write replaces it.
          const existing = [...rows(table).values()].find(
            (r) => !r.deleted && r.categoryId === input.categoryId && r.month === input.month,
          );
          if (existing) id = existing.id;
        }
        const t = rows(table, true);
        const prev = t.get(id);
        const saved = { ...defaultsOf(table), ...prev, ...input, id, budgetId, updatedAt: stamp(prev?.updatedAt), deleted: false };
        t.set(id, saved);
        touched.add(table);
        return copy(saved) as T;
      },

      async upsertMany<T>(table: TableName, input: UpsertInput<T>[]): Promise<T[]> {
        if (input.length === 0) return [];
        if (!touched) return repo.transaction((tx) => tx.upsertMany<T>(table, input));
        const out: T[] = [];
        for (const row of input) out.push(await repo.upsert<T>(table, row));
        return out;
      },

      async softDelete(table: TableName, id: string): Promise<void> {
        if (!touched) return repo.transaction((tx) => tx.softDelete(table, id));
        const t = rows(table, true);
        const r = t.get(id);
        if (r) t.set(id, { ...r, deleted: true, updatedAt: stamp(r.updatedAt) });
        touched.add(table);
      },

      async softDeleteMany(table: TableName, ids: string[]): Promise<void> {
        if (ids.length === 0) return;
        if (!touched) return repo.transaction((tx) => tx.softDeleteMany(table, ids));
        for (const id of ids) await repo.softDelete(table, id);
      },

      async updateMany<T>(table: TableName, ids: string[], values: Partial<T>): Promise<void> {
        if (ids.length === 0) return;
        if (!touched) return repo.transaction((tx) => tx.updateMany<T>(table, ids, values));
        const t = rows(table, true);
        for (const id of ids) {
          const r = t.get(id);
          if (r && !r.deleted) t.set(id, { ...r, ...copy(values), updatedAt: stamp(r.updatedAt) });
        }
        touched.add(table);
      },

      /** Atomic: fn writes to a copy that replaces the store on success. Use only the tx repo inside fn. */
      transaction<R>(fn: (r: Repository) => Promise<R>): Promise<R> {
        if (touched) return fn(repo); // tx repo: join the open transaction
        const run = async () => {
          const work: Store = new Map([...committed].map(([k, v]) => [k, new Map(v)]));
          const tx = new Set<TableName>();
          const result = await fn(makeRepo(() => work, tx));
          committed = work;
          for (const t of tx) for (const cb of [...listeners]) cb(t);
          return result;
        };
        const next = lock.then(run, run);
        lock = next.catch(() => undefined);
        return next;
      },

      onChange(cb) {
        listeners.add(cb);
        return () => {
          listeners.delete(cb);
        };
      },
    };
    return repo;
  }

  return makeRepo(() => committed, null);
}
