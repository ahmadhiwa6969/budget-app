import { useCallback, useEffect, useRef, useState } from 'react';
import { NotDone, sayNotDone } from '../undo/undoOffer';

/**
 * Runs an async action once at a time and keeps its error message for display. `then` runs when it worked, but not when the screen or
 * sheet was closed meanwhile: another one can be open by then.
 */
export function useAction() {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const inFlight = useRef(false);
  const isOpen = useRef(false);
  useEffect(() => {
    isOpen.current = true;
    return () => void (isOpen.current = false);
  }, []);
  const run = useCallback(async (fn: () => Promise<void>, then?: () => void) => {
    if (inFlight.current) return;
    inFlight.current = true;
    setBusy(true);
    setError(null);
    try {
      await fn();
      if (isOpen.current) then?.();
    } catch (e) {
      if (!isOpen.current && e instanceof NotDone) sayNotDone(e);
      setError(e instanceof Error ? e.message : String(e));
    } finally {
      inFlight.current = false;
      setBusy(false);
    }
  }, []);
  return { run, busy, error };
}
