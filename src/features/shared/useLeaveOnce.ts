import { useCallback, useEffect, useRef } from 'react';

/**
 * Leaves the screen at most once, and not at all after it has gone: closing during a save leaves at once, and the save,
 * when it is done, must not leave the next screen as well.
 */
export function useLeaveOnce(leave: () => void) {
  const hasLeft = useRef(false);
  useEffect(() => {
    hasLeft.current = false;
    return () => {
      hasLeft.current = true;
    };
  }, []);
  return useCallback(() => {
    if (hasLeft.current) return;
    hasLeft.current = true;
    leave();
  }, [leave]);
}
