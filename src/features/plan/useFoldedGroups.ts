import { useCallback, useEffect, useState } from 'react';
import { useTipStore } from '../../ui/components';

export const FOLDED_KEY = 'plan.folded';

/** Ids of collapsed Plan groups, persisted in the device store (the one the tips use) under `plan.folded`. */
export function useFoldedGroups() {
  const store = useTipStore();
  const [folded, setFolded] = useState<ReadonlySet<string>>(() => new Set());

  useEffect(() => {
    let alive = true;
    store.get(FOLDED_KEY).then((raw) => {
      if (!alive || !raw) return;
      try {
        const ids: unknown = JSON.parse(raw);
        if (Array.isArray(ids)) setFolded(new Set(ids.filter((i): i is string => typeof i === 'string')));
      } catch {
        // A damaged value just means nothing is folded.
      }
    });
    return () => {
      alive = false;
    };
  }, [store]);

  const toggle = useCallback(
    (id: string) => {
      setFolded((prev) => {
        const next = new Set(prev);
        if (!next.delete(id)) next.add(id);
        void store.set(FOLDED_KEY, JSON.stringify([...next]));
        return next;
      });
    },
    [store],
  );

  return { folded, toggle };
}
