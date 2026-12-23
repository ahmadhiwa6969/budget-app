import { captureStore } from '../../data/captureStore';
import type { Db } from '../../data/sqliteRepository';
import { captureAvailable, captureStatus } from '../../platform/notificationCapture';

/** Whether this budget reads any app on this phone. Never throws. */
export async function readsApps(db: Db | null): Promise<boolean> {
  if (!captureAvailable || !db) return false;
  try {
    return (await captureStore(db).apps()).length > 0;
  } catch {
    return false;
  }
}

/**
 * Lets Android connect the listener again when it was dropped, as after an update of Budget: the phone asks for that
 * whenever its status is read. Never throws; without an answer the settings screen says what is wrong.
 */
export async function reconnectCapture(db: Db | null): Promise<void> {
  try {
    if (await readsApps(db)) await captureStatus();
  } catch {
    // The next return to Budget asks again.
  }
}
