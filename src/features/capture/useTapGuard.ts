import { useCallback, useLayoutEffect, useRef } from 'react';

/** The second tap of a double tap comes within this time. */
const DOUBLE_TAP_MS = 350;

/**
 * Runs what a tap asks for, unless it comes right after another tap or right after `shown` changed: such a tap was meant
 * for what was under the finger before.
 */
export function useTapGuard(shown?: unknown): (act: () => void) => void {
  const since = useRef(0);
  useLayoutEffect(() => {
    since.current = Date.now();
  }, [shown]);
  return useCallback((act) => {
    const passed = Date.now() - since.current;
    if (passed >= 0 && passed < DOUBLE_TAP_MS) return;
    since.current = Date.now();
    act();
  }, []);
}
