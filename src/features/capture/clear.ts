import { captureStore } from '../../data/captureStore';
import type { Db } from '../../data/sqliteRepository';
import { clearNativeCapture } from '../../platform/notificationCapture';

let generation = 0;
let clearsRunning = 0;

/** Changes whenever the messages read so far must no longer be used. Compare it before every write. */
export function captureGeneration(): number {
  return generation;
}

export const isClearingCapture = (): boolean => clearsRunning > 0;

/** Ends the work in progress without erasing anything. */
export function stopCapture(): void {
  generation++;
}

/** Turns capture off and erases the phone's queue, then the tables. False when a part failed; both are always tried. */
export async function eraseCapture(db: Db | null): Promise<boolean> {
  generation++;
  clearsRunning++;
  let isErased = true;
  try {
    for (const erase of [clearNativeCapture, async () => db && captureStore(db).clear()]) {
      try {
        await erase();
      } catch {
        isErased = false;
      }
    }
  } finally {
    // Again, for whatever began while this ran.
    generation++;
    clearsRunning--;
  }
  return isErased;
}

/** Every transition to "no signed-in user". Never throws, so that it cannot hold up a sign-out. */
export async function clearCapture(db: Db | null): Promise<void> {
  if (!(await eraseCapture(db))) console.warn('Captured payments could not all be erased from this phone.');
}
