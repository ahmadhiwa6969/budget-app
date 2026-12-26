import { useEffect, useRef, useState } from 'react';
import { offerFor, type Undoable, withUndo } from './undoOffer';

/** What an action did, how to undo it, and what the owner reads when it is `unfinished` (web: a request failed). */
export type Outcome<D> = { done: D; offer: Undoable; unfinished: string | null };

/**
 * For a sheet whose action is several requests on the web. When it stays unfinished the sheet stays open and `act` throws the reason;
 * trying again in this sheet gets what was `done` as `earlier`, and one undo stands for both. All of it ends with the sheet: what is
 * unfinished then, or ends later, is offered at once. `isBegun`: a part is done.
 */
export function useUnfinished<D>() {
  const kept = useRef<{ outcome: Outcome<D>; offer: (o: Undoable) => void } | null>(null);
  const isOpen = useRef(false);
  const isRunning = useRef(false);
  const [isBegun, setBegun] = useState(false);
  const offerKept = () => {
    const last = kept.current;
    kept.current = null;
    last?.offer(last.outcome.offer);
  };
  useEffect(() => {
    isOpen.current = true;
    return () => {
      isOpen.current = false;
      if (!isRunning.current) offerKept(); // otherwise what runs goes on with it
    };
  }, []);
  /** `about`: what the owner reads when it failed after the sheet was closed. */
  const act = async (about: string, run: (earlier: D | null) => Promise<Outcome<D>>): Promise<void> => {
    const offer = offerFor();
    const earlier = kept.current?.outcome.done ?? null;
    isRunning.current = true;
    await withUndo(
      [],
      async () => {
        const outcome = await run(earlier);
        kept.current = outcome.unfinished && isOpen.current ? { outcome, offer } : null;
        return kept.current ? null : outcome.offer;
      },
      about,
    ).finally(() => {
      isRunning.current = false;
      if (!isOpen.current) offerKept();
    });
    const { current } = kept as { current: { outcome: Outcome<D> } | null };
    if (current) {
      setBegun(true);
      throw new Error(current.outcome.unfinished!);
    }
  };
  return { act, isBegun };
}

const NEXT = 'You can try again, or close this and undo it.';
export const MAYBE_DONE = `The server didn't answer, so this may be done already. ${NEXT}`;
export const partlyDone = (why = "The server didn't answer.") => `Only a part of this is done: ${why.replace(/\.?$/, '.')} ${NEXT}`;
