import { useSyncExternalStore } from 'react';

/**
 * True from "Finish" until the user leaves the Done step. While it is set the routing guard keeps
 * the app on the onboarding screen, even though the budget becomes seeded part-way through.
 */
let active = false;
const listeners = new Set<() => void>();

export function setOnboardingInProgress(value: boolean): void {
  if (active === value) return;
  active = value;
  listeners.forEach((l) => l());
}

export function useOnboardingInProgress(): boolean {
  return useSyncExternalStore(
    (l) => {
      listeners.add(l);
      return () => listeners.delete(l);
    },
    () => active,
  );
}
