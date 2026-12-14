export type AppearanceChoice = 'system' | 'light' | 'dark';
export const APPEARANCE_KEY = 'appearance';

/** The stored choice; anything missing, unknown or unreadable is `system`. Never throws. */
export function readAppearanceChoice(): AppearanceChoice {
  try {
    if (typeof localStorage === 'undefined') return 'system';
    const v = localStorage.getItem(APPEARANCE_KEY);
    return v === 'light' || v === 'dark' ? v : 'system';
  } catch {
    return 'system';
  }
}

export function writeAppearanceChoice(choice: AppearanceChoice): void {
  try {
    if (typeof localStorage !== 'undefined') localStorage.setItem(APPEARANCE_KEY, choice);
  } catch {
    // Boot must never crash on a failed write; the choice just isn't remembered.
  }
}
