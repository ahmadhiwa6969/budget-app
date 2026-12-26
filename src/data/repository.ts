export type TableName =
  | 'budgets'
  | 'accounts'
  | 'category_groups'
  | 'categories'
  | 'payees'
  | 'scheduled_transactions'
  | 'transactions'
  | 'subtransactions'
  | 'assignments'
  | 'transfer_shortcuts'
  | 'rates'
  | 'budget_settings';

type SyncMeta = 'updatedAt' | 'deleted' | 'budgetId';

/** updatedAt/deleted/budgetId are always set by the repository (any passed values are ignored). */
export type UpsertInput<T> = Omit<T, SyncMeta | 'id'> & { id?: string };

/** `butUndone` leaves out transactions that a restore undid (see UNDONE_FLAG). */
export type ExistingOpts = { butUndone?: boolean };

/**
 * The `flag` of a deleted transaction that a restore undid: as far as an import or a schedule can tell, it was never entered.
 * One that the owner deleted has another flag or none, and stays deleted. It is on the row, so every device and the web see it.
 */
export const UNDONE_FLAG = 'undone';

/** Rows that the web can change by their ids in one request, for the ids stand in its address. */
export const ID_WRITE = 200;
/** Rows that the web sends whole in one request. */
export const ROW_WRITE = 500;

export interface Repository {
  /** Excludes deleted rows. */
  list<T>(table: TableName, where?: Partial<T>): Promise<T[]>;
  /** Live rows whose `column` has one of `values`, in no order: any number of them, in as few requests as possible. */
  listIn<T>(table: TableName, column: keyof T & string, values: string[]): Promise<T[]>;
  /** Null for missing or deleted rows. */
  get<T>(table: TableName, id: string): Promise<T | null>;
  /** The row as stored, soft-deleted ones included (scoped to the budget like list); null if absent. */
  getIncludingDeleted<T>(table: TableName, id: string): Promise<T | null>;
  /** The subset of `ids` stored in the budget, live or soft-deleted (missing ids are left out). */
  existingIds(table: TableName, ids: string[], opts?: ExistingOpts): Promise<Set<string>>;
  /**
   * Always sets updatedAt = max(now, last stamp + 1 ms, stored row's updatedAt + 1 ms) — strictly
   * increasing per client and per row, so a device whose clock runs behind still wins with a later
   * edit — and deleted = false; enqueues outbox on SQLite.
   */
  upsert<T>(table: TableName, row: UpsertInput<T>): Promise<T>;
  /**
   * upsert() for several rows of one table, as one write: atomic on SQLite and in memory (joins an
   * open transaction), a single INSERT … ON CONFLICT statement on Supabase. Returns rows in input order.
   */
  upsertMany<T>(table: TableName, rows: UpsertInput<T>[]): Promise<T[]>;
  /** Stamps updatedAt past the stored row's, so an edit always beats the version it replaces. */
  softDelete(table: TableName, id: string): Promise<void>;
  /** softDelete() for several rows of one table, as one write (see upsertMany). On the web at most ID_WRITE of them. */
  softDeleteMany(table: TableName, ids: string[]): Promise<void>;
  /**
   * Writes `values` into the live rows with these ids, as one write, and leaves their other columns as they are stored, also when another
   * device changed them a moment ago. On the web at most ID_WRITE rows.
   */
  updateMany<T>(table: TableName, ids: string[], values: Partial<Omit<T, SyncMeta | 'id'>>): Promise<void>;
  transaction<R>(fn: (repo: Repository) => Promise<R>): Promise<R>;
  /** Fires after a write commits (once per touched table per transaction). Returns unsubscribe. */
  onChange(cb: (table: TableName) => void): () => void;
  /**
   * Web only: announce every table as changed so views re-read data other devices wrote (the
   * web has no sync engine to tell it). Absent where local writes are the only source of change.
   */
  refresh?(): void;
  /** Web only: its transaction() is none, so what is written stays when a later write fails. */
  isPiecemeal?: true;
}

export const ALL_TABLES: TableName[] = [
  'budgets',
  'accounts',
  'category_groups',
  'categories',
  'payees',
  'scheduled_transactions',
  'transactions',
  'subtransactions',
  'assignments',
  'transfer_shortcuts',
  'rates',
  'budget_settings',
];

/** ISO ms → epoch ms (0 for a missing or malformed value). */
export const isoMs = (iso: string | null | undefined): number => {
  const ms = iso ? new Date(iso).getTime() : NaN;
  return Number.isFinite(ms) ? ms : 0;
};
