import { useRef, useState } from 'react';
import { uuidv7 } from 'uuidv7';
import type { Transaction } from '../../domain/types';

/** What of a payment is shown and used once it is saved. */
export type SavedRow = Pick<Transaction, 'id' | 'accountId' | 'categoryId' | 'payeeId' | 'name' | 'amount' | 'date' | 'time' | 'rateMilli'>;

/**
 * A payment that is saved although something after it failed: its schedule, or an extra, which is its photos or its favourite. The
 * next save goes on from there. The photos that are left are in usePhotos.
 */
export type Written = { row: SavedRow } & ({ left: 'schedule' } | { left: 'extras'; isFavouriteLeft: boolean });

/**
 * The save of the Expense and Income form. It lives in the screen around the form, so a form that goes away can't take
 * with it what is already written. `leave` closes the screen after a save that did everything.
 */
export function useEntrySave(leave: () => void) {
  /** Set by the save itself as soon as a row is written; what a retry goes by. */
  const written = useRef<Written | null>(null);
  /** Of the new payment, the same for every try: on the web a try whose answer was lost can have written it already. */
  const [newId] = useState(uuidv7);
  const isLocked = useRef(false);
  const [state, setState] = useState<{ isSaving: boolean; unfinished: Written | null }>({ isSaving: false, unfinished: null });
  return {
    written,
    newId,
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
