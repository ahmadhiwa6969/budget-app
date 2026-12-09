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

export type UpsertInput<T> = Omit<T, SyncMeta | 'id'> & {
  id?: string;
  updatedAt?: string;
  deleted?: boolean;
};

export interface Repository {
  /** Excludes deleted rows. */
  list<T>(table: TableName, where?: Partial<T>): Promise<T[]>;
  /** Null for missing or deleted rows. */
  get<T>(table: TableName, id: string): Promise<T | null>;
  /** Sets updatedAt = now (unless provided, e.g. by sync), deleted = false; enqueues outbox on SQLite. */
  upsert<T>(table: TableName, row: UpsertInput<T>): Promise<T>;
  softDelete(table: TableName, id: string): Promise<void>;
  transaction<R>(fn: (repo: Repository) => Promise<R>): Promise<R>;
  /** Fires after a write commits (once per touched table per transaction). Returns unsubscribe. */
  onChange(cb: (table: TableName) => void): () => void;
}
