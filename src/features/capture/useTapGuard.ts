import { useCallback, useEffect, useRef, useState } from 'react';

/** The second tap of a double tap comes within this time. */
export const DOUBLE_TAP_MS = 350;

/** Runs what a tap asks for, unless it is the second one of a double tap. */
export function useOneTap(): (act: () => void) => void {
  const last = useRef(0);
  return useCallback((act) => {
    const passed = Date.now() - last.current;
    if (passed >= 0 && passed < DOUBLE_TAP_MS) return;
    last.current = Date.now();
    act();
  }, []);
}

/**
 * False right after `shown` first appeared or changed: a tap then was meant for what was under the finger before.
 * Buttons show that they wait, so that no tap is lost without a reason.
 */
export function useSettled(shown: string): boolean {
  const [settled, setSettled] = useState<string | null>(null);
  useEffect(() => {
    const timer = setTimeout(() => setSettled(shown), DOUBLE_TAP_MS);
    return () => clearTimeout(timer);
  }, [shown]);
  return settled === shown;
}
