import type { Repository, TableName } from '../../src/data/repository';

/**
 * A repository as the web has it: without transactions, on a connection that can go. Write number `cut.at` fails, before it reached
 * the server or, with `isWritten`, after it: then only its answer is lost. While `cut.isDown`, nothing can be read or written.
 * With `goesDown` the connection is gone from then on. `meanwhile` runs when write number n has reached the server: another device.
 * The next write reaches the server only when `cut.held` ends.
 */
export function piecemeal(repo: Repository) {
  const cut = { at: Infinity, isWritten: false, n: 0, isDown: false, held: null as Promise<void> | null, goesDown: false, meanwhile: null as ((n: number) => Promise<unknown>) | null };
  const answer = <A extends unknown[], R>(fn: (...a: A) => Promise<R>) => async (...a: A) => {
    if (cut.isDown) throw new Error('no answer');
    return fn(...a);
  };
  const write = <A extends unknown[], R>(fn: (...a: A) => Promise<R>) =>
    answer(async (...a: A) => {
      if (Array.isArray(a[1]) && a[1].length === 0) return fn(...a); // nothing to send
      const isCut = ++cut.n === cut.at;
      const { held } = cut;
      cut.held = null;
      if (held) {
        const asked = Date.now();
        await held;
        // The server drops a row that is older than what it has by then (lww_guard).
        const [table, rows] = a as unknown as [TableName, { id: string }[]];
        if (Array.isArray(rows)) {
          const stored = await Promise.all(rows.map((r) => repo.getIncludingDeleted<{ updatedAt: string }>(table, r.id)));
          a[1] = rows.filter((_, i) => !stored[i] || Date.parse(stored[i].updatedAt) <= asked);
        }
      }
      if (isCut && cut.goesDown) cut.isDown = true;
      if (isCut && !cut.isWritten) throw new Error('no answer');
      const n = cut.n;
      const r = await fn(...a);
      await cut.meanwhile?.(n);
      if (isCut) throw new Error('no answer');
      return r;
    });
  const listeners = new Set<Parameters<Repository['onChange']>[0]>();
  const self: Repository = {
    ...repo,
    list: answer(repo.list) as Repository['list'],
    listIn: answer(repo.listIn as (...a: unknown[]) => Promise<unknown>) as Repository['listIn'],
    get: answer(repo.get) as Repository['get'],
    getIncludingDeleted: answer(repo.getIncludingDeleted) as Repository['getIncludingDeleted'],
    existingIds: answer(repo.existingIds),
    upsert: write(repo.upsert as (...a: unknown[]) => Promise<unknown>) as Repository['upsert'],
    upsertMany: write(repo.upsertMany as (...a: unknown[]) => Promise<unknown>) as Repository['upsertMany'],
    softDelete: write(repo.softDelete),
    softDeleteMany: write(repo.softDeleteMany),
    updateMany: write(repo.updateMany as (...a: unknown[]) => Promise<unknown>) as Repository['updateMany'],
    transaction: (fn) => fn(self),
    onChange(cb) {
      listeners.add(cb);
      const off = repo.onChange(cb);
      return () => {
        listeners.delete(cb);
        off();
      };
    },
    isPiecemeal: true,
  };
  return {
    repo: self,
    cut,
    /** As the web does each minute: everything is read again. */
    refresh: () => (['accounts', 'categories', 'transactions', 'payees', 'scheduled_transactions'] as const).forEach((t) => listeners.forEach((cb) => cb(t))),
  };
}
