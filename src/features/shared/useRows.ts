import { useEffect, useState } from 'react';
import type { TableName } from '../../data/repository';
import { useRepo } from '../data';

/**
 * All live rows of a table; null until first loaded. Re-reads whenever the table changes. A table that can't be read
 * stays null, or with `emptyOnError` is taken as empty until it can.
 */
export function useRows<T>(table: TableName, { emptyOnError = false }: { emptyOnError?: boolean } = {}): T[] | null {
  const repo = useRepo();
  const [rows, setRows] = useState<{ repo: unknown; list: T[] } | null>(null);
  useEffect(() => {
    let alive = true;
    let seq = 0;
    const load = () => {
      const mine = ++seq;
      repo.list<T>(table).then(
        (list) => alive && mine === seq && setRows({ repo, list }),
        (e) => {
          console.warn(`Could not read ${table}:`, e);
          if (alive && emptyOnError) setRows((old) => (old?.repo === repo ? old : { repo, list: [] }));
        },
      );
    };
    const unsub = repo.onChange((t) => t === table && load());
    load();
    return () => {
      alive = false;
      unsub();
    };
  }, [repo, table, emptyOnError]);
  return rows?.repo === repo ? rows.list : null;
}
