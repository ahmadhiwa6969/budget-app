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

/** A row that a transaction of the web writes: as it was before (null: there was none), and as it is after it. */
export type Change = { table: TableName; was: Record<string, any> | null; now: Record<string, any> };
/** done: the server has it. never: it hasn't, and never will have. unknown: every row has been changed since, so nobody can tell. */
export type Settled = 'done' | 'never' | 'unknown';
/** Web: nobody answered the call that writes a whole transaction. All of it is done, or nothing. */
export class Unanswered extends Error {
  constructor(
    /** What the transaction returned. */
    readonly result: unknown,
    readonly changes: Change[],
    /** Sends the same call again, which never does anything twice, and so finds out. Throws when nobody answers again. */
    readonly settle: () => Promise<Settled>,
  ) {
    super("The server didn't answer, so this may be done already. Please look before you try again.");
  }
}
/** Web: other devices changed what this rests on, however often it began anew. Nothing is written. */
export class Overtaken extends Error {
  constructor() {
    super('This was changed on another device at the same moment. Please look again.');
  }
}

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
   * upsert() for several rows of one table, all or none (joins an open transaction). Returns rows in
   * input order.
   */
  upsertMany<T>(table: TableName, rows: UpsertInput<T>[]): Promise<T[]>;
  /** Stamps updatedAt past the stored row's, so an edit always beats the version it replaces. */
  softDelete(table: TableName, id: string): Promise<void>;
  /** softDelete() for several rows of one table, as one write (see upsertMany). */
  softDeleteMany(table: TableName, ids: string[]): Promise<void>;
  /**
   * Writes `values` into the live rows with these ids, as one write, and leaves their other columns as they are stored, also when another
   * device changed them a moment ago.
   */
  updateMany<T>(table: TableName, ids: string[], values: Partial<Omit<T, SyncMeta | 'id'>>): Promise<void>;
  /**
   * All that `fn` writes, or none of it, one transaction after the other. Inside `fn` use only the repository that it gets.
   *
   * On the web `fn` reads from the server, and what it writes goes up in one call at its end. The server refuses that when something is
   * not as `fn` read it; `fn` then runs again, 3 times in all, so it may change nothing but what it writes and what it makes itself. Then
   * it throws Overtaken; and Unanswered when nobody answers the call.
   */
  transaction<R>(fn: (repo: Repository) => Promise<R>): Promise<R>;
  /** Fires after a write commits (once per touched table per transaction). Returns unsubscribe. */
  onChange(cb: (table: TableName) => void): () => void;
  /**
   * Web only: announce every table as changed so views re-read data other devices wrote (the
   * web has no sync engine to tell it). Absent where local writes are the only source of change.
   */
  refresh?(): void;
  /** Web only: the server ends a transaction that takes longer than some seconds. Many thousands of rows have to go in several. */
  isTimed?: true;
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
