import { join } from 'path';
import { Worker } from 'worker_threads';

/** A PGlite database running in a worker thread (see pgliteWorker.mjs). */
export type TestPg = {
  exec(sql: string): Promise<void>;
  query<T = Record<string, any>>(sql: string, params?: unknown[]): Promise<{ rows: T[] }>;
  /** Keeps the database as it is now, as the starting point for restore(). */
  save(): Promise<void>;
  /** Continues in a fresh copy of the saved database, in a new session (superuser, no settings). */
  restore(): Promise<void>;
  close(): Promise<void>;
};

export function startPglite(): TestPg {
  const worker = new Worker(join(__dirname, 'pgliteWorker.mjs'));
  const pending = new Map<number, { resolve: (v: any) => void; reject: (e: Error) => void }>();
  let next = 0;
  worker.on('message', ({ id, result, error, code }) => {
    const p = pending.get(id)!;
    pending.delete(id);
    if (error !== undefined) p.reject(Object.assign(new Error(error), code ? { code } : {}));
    else p.resolve(result);
  });
  const call = (method: 'exec' | 'query' | 'save' | 'restore', sql?: string, params?: unknown[]) =>
    new Promise<any>((resolve, reject) => {
      const id = next++;
      pending.set(id, { resolve, reject });
      worker.postMessage({ id, method, sql, params });
    });
  return {
    exec: async (sql) => {
      await call('exec', sql);
    },
    query: (sql, params) => call('query', sql, params),
    save: () => call('save'),
    restore: () => call('restore'),
    close: async () => {
      await worker.terminate();
    },
  };
}
