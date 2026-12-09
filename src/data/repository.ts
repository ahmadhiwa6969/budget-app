export type TableName =
  | 'budgets'
  | 'accounts'
  | 'category_groups'
  | 'categories'
  | 'payees'
  | 'transactions'
  | 'subtransactions'
  | 'assignments'
  | 'transfer_shortcuts'
  | 'rates';

type SyncMeta = 'updatedAt' | 'deleted' | 'budgetId';

/** updatedAt/deleted/budgetId are always set by the repository (any passed values are ignored). */
export type UpsertInput<T> = Omit<T, SyncMeta | 'id'> & { id?: string };

export interface Repository {
  /** Excludes deleted rows. */
  list<T>(table: TableName, where?: Partial<T>): Promise<T[]>;
  /** Null for missing or deleted rows. */
  get<T>(table: TableName, id: string): Promise<T | null>;
  /** Always sets updatedAt = now (strictly increasing), deleted = false; enqueues outbox on SQLite. */
  upsert<T>(table: TableName, row: UpsertInput<T>): Promise<T>;
  softDelete(table: TableName, id: string): Promise<void>;
  transaction<R>(fn: (repo: Repository) => Promise<R>): Promise<R>;
  /** Fires after a write commits (once per touched table per transaction). Returns unsubscribe. */
  onChange(cb: (table: TableName) => void): () => void;
}
