import { useEffect, useState } from 'react';
import type { TableName } from '../../data/repository';
import { useRepo } from '../data';

/** All live rows of a table; null until first loaded. Re-reads whenever the table changes. */
export function useRows<T>(table: TableName): T[] | null {
  const repo = useRepo();
  const [rows, setRows] = useState<{ repo: unknown; list: T[] } | null>(null);
  useEffect(() => {
    let alive = true;
    let seq = 0;
    const load = () => {
      const mine = ++seq;
      repo.list<T>(table).then(
        (list) => alive && mine === seq && setRows({ repo, list }),
        (e) => console.warn(`Could not read ${table}:`, e),
      );
    };
    const unsub = repo.onChange((t) => t === table && load());
    load();
    return () => {
      alive = false;
      unsub();
    };
  }, [repo, table]);
  return rows?.repo === repo ? rows.list : null;
}
