import { useRef, useState } from 'react';
import type { Transaction } from '../../domain/types';

/** A payment that is saved although something after it failed: its schedule, or its favourite. The next save goes on from there. */
export type Written = { row: Transaction; left: 'schedule' | 'favourite' };

/**
 * The save of the Expense and Income form. It lives in the screen around the form, so a form that goes away can't take
 * with it what is already written. `leave` closes the screen after a save that did everything.
 */
export function useEntrySave(leave: () => void) {
  /** Set by the save itself as soon as a row is written; what a retry goes by. */
  const written = useRef<Written | null>(null);
  const isLocked = useRef(false);
  const [state, setState] = useState<{ isSaving: boolean; unfinished: Written | null }>({ isSaving: false, unfinished: null });
  return {
    written,
    /** True until the save has failed; after one that did everything the screen closes, so it stays true. */
    isSaving: state.isSaving,
    /** What is written, once something after it has failed. */
    unfinished: state.unfinished,
    /** Runs one save at a time, and none after one that did everything. */
    async run(work: () => Promise<void>) {
      if (isLocked.current) return;
      isLocked.current = true;
      setState((s) => ({ ...s, isSaving: true }));
      try {
        await work();
      } catch (e) {
        isLocked.current = false;
        setState({ isSaving: false, unfinished: written.current });
        throw e;
      }
      leave();
    },
    /** The change, but not while a save runs: it would be missing from what is saved. */
    unlessSaving:
      <A extends unknown[]>(change: (...args: A) => void) =>
      (...args: A) => {
        if (!isLocked.current) change(...args);
      },
  };
}
export type EntrySave = ReturnType<typeof useEntrySave>;
