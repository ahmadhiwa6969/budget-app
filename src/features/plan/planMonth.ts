import { useEffect } from 'react';

const listeners = new Set<() => void>();

/**
 * Brings an already open Plan back to the current month (it stays mounted behind other screens, on
 * whichever month it was left). A Plan opened later starts there by itself.
 */
export function showCurrentMonthOnPlan(): void {
  for (const show of listeners) show();
}

/** Plan's side: `show` runs on every `showCurrentMonthOnPlan()`. Pass a stable function. */
export function useShowCurrentMonth(show: () => void): void {
  useEffect(() => {
    listeners.add(show);
    return () => {
      listeners.delete(show);
    };
  }, [show]);
}
