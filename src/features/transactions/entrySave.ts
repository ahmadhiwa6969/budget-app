import { useRef, useState } from 'react';
import { uuidv7 } from 'uuidv7';
import { createTries } from '../../data/unanswered';
import type { Transaction } from '../../domain/types';
import { useRepo } from '../data';

/** What of a payment is shown and used once it is saved. */
export type SavedRow = Pick<Transaction, 'id' | 'accountId' | 'categoryId' | 'payeeId' | 'name' | 'amount' | 'date' | 'time' | 'rateMilli'>;

/**
 * A payment that is saved although something after it failed: its schedule, or an extra, which is its photos or its favourite. The
 * next save goes on from there. The photos that are left are in usePhotos.
 */
export type Written = { row: SavedRow } & ({ left: 'schedule' } | { left: 'extras'; isFavouriteLeft: boolean });

/**
 * The save of all tabs: one at a time, for they share `attempt`. What is `written` and `unfinished` is of Expense and Income. It lives in
 * the screen around the form, so a form that goes away can't take with it what is already written. `leave` closes the screen after a save that did everything.
 */
export function useEntrySave(leave: () => void) {
  /** Set by the save itself as soon as a row is written; what a retry goes by. */
  const written = useRef<Written | null>(null);
  const repo = useRepo();
  const [attempt] = useState(() => createTries(repo));
  const [paymentId] = useState(uuidv7);
  const isLocked = useRef(false);
  const [state, setState] = useState<{ isSaving: boolean; unfinished: Written | null }>({ isSaving: false, unfinished: null });
  return {
    written,
    /** What writes goes through it: after a try that nobody answered (web), the next one doesn't save anything twice. */
    attempt,
    /** Of a new payment, the same at every try: when something after it failed, it gets what the form says now, instead of a second one. */
    paymentId,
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
