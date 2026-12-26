import { useMemo, useState } from 'react';
import type { Transaction } from '../../domain/types';
import { useHardwareBack, useIsInFront } from '../../ui/components';

export type Selection = {
  isOn: boolean;
  /** The chosen rows, in the order of the list. */
  chosen: Transaction[];
  has(id: string): boolean;
  isAll: boolean;
  /** While an action runs nothing can be chosen, and Back does nothing. */
  isLocked: boolean;
  setLocked(is: boolean): void;
  /** Starts choosing, with this row. */
  start(id?: string): void;
  toggle(id: string): void;
  all(): void;
  /** Leaves only these chosen. */
  keep(ids: string[]): void;
  end(): void;
};

const NONE: ReadonlySet<string> = new Set();

/**
 * The rows that the owner chose out of `rows`: all that the list has under its filter now, drawn or not. A row that leaves the list loses
 * its mark for good, so that no action touches what the owner doesn't see. The phone's Back ends choosing.
 */
export function useSelection(rows: Transaction[] | null): Selection {
  const [marks, setMarks] = useState<ReadonlySet<string> | null>(null);
  const [isLocked, setLocked] = useState(false);
  const chosen = useMemo(() => (marks && rows ? rows.filter((t) => marks.has(t.id)) : []), [marks, rows]);
  // In this render already: no press can come in between.
  if (marks && rows && chosen.length < marks.size) setMarks(new Set(chosen.map((t) => t.id)));
  const isOn = marks !== null;
  const end = () => {
    setMarks(null);
    setLocked(false);
  };
  useHardwareBack(() => {
    if (!isLocked) end();
    return true;
  }, useIsInFront() && isOn);
  const change = (next: (was: ReadonlySet<string>) => ReadonlySet<string>) => {
    if (!isLocked) setMarks((was) => next(was ?? NONE));
  };
  return {
    isOn,
    chosen,
    has: (id) => marks?.has(id) ?? false,
    isAll: rows !== null && chosen.length === rows.length,
    isLocked,
    setLocked,
    start: (id) => change((was) => (id === undefined ? was : new Set([...was, id]))),
    toggle: (id) =>
      change((was) => {
        const next = new Set(was);
        if (!next.delete(id)) next.add(id);
        return next;
      }),
    keep: (ids) => setMarks(new Set(ids.filter((id) => rows?.some((t) => t.id === id)))),
    all: () => change(() => new Set(rows?.map((t) => t.id))),
    end,
  };
}

/** What a row needs to be chosen. */
export const choiceOf = (s: Selection, id: string) => ({
  isChosen: s.isOn ? s.has(id) : null,
  onChoose: () => (s.isOn ? s.toggle(id) : s.start(id)),
});
