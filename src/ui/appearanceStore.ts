import Storage from 'expo-sqlite/kv-store';

export type AppearanceChoice = 'system' | 'light' | 'dark';
export const APPEARANCE_KEY = 'appearance';

/** The stored choice; anything missing, unknown or unreadable is `system`. Never throws. */
export function readAppearanceChoice(): AppearanceChoice {
  try {
    const v = Storage.getItemSync(APPEARANCE_KEY);
    return v === 'light' || v === 'dark' ? v : 'system';
  } catch {
    return 'system';
  }
}

export function writeAppearanceChoice(choice: AppearanceChoice): void {
  try {
    Storage.setItemSync(APPEARANCE_KEY, choice);
  } catch {
    // Boot must never crash on a failed write; the choice just isn't remembered.
  }
}
