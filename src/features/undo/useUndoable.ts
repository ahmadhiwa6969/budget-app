import { useCallback, useRef } from 'react';
import { type Undoable, withUndo } from './undoOffer';

/** What a service returned, how to undo it, and what the owner reads when it is `unfinished` (web: a request failed). */
type Outcome<D> = { done: D; offer: Undoable; unfinished: string | null };

/**
 * For the actions of a sheet, whose undo is offered below it. When one stays unfinished the sheet stays open and `act` throws the reason;
 * trying again gets what was `done` as `earlier`, so that nothing is done twice and one undo stands for all. `settle`, when the sheet
 * closes, offers the undo of what stayed unfinished. `about`: an action with another one starts afresh.
 */
export function useUndoable<D>() {
  const kept = useRef<(Outcome<D> & { about: string }) | null>(null);
  const act = useCallback(async (about: string, run: (earlier: D | null) => Promise<Outcome<D> | null>): Promise<void> => {
    const earlier = kept.current?.about === about ? kept.current.done : null;
    await withUndo([], async () => {
      const outcome = await run(earlier);
      kept.current = outcome?.unfinished ? { ...outcome, about } : null;
      return outcome && !outcome.unfinished ? outcome.offer : null;
    });
    if (kept.current?.unfinished) throw new Error(kept.current.unfinished);
  }, []);
  const settle = useCallback(() => {
    const last = kept.current;
    kept.current = null;
    if (last) void withUndo([], async () => last.offer);
  }, []);
  return { act, settle };
}

export const MAYBE_DONE = "The server didn't answer, so this may be done already. You can try again, or close this and undo it.";
export const PARTLY_DONE = "The server didn't answer, so only a part of this is done. You can try again, or close this and undo it.";
