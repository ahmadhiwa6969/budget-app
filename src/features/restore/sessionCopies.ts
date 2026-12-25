import { readBudget } from '../../data/restore';
import { type Db, isRestoreWaiting, readOutbox } from '../../data/sqliteRepository';
import { COPIES_KEPT, deleteAllCopies, documentsFolder, isSignOutCopy, listCopies, pruneCopies } from '../../platform/restoreCopies';
import { deleteReceiptFiles } from '../../platform/receiptFiles';
import { deleteSharedFiles } from '../../platform/sharedFiles';
import { exportOf, holdsSame, neededCopies, openCopies, saveExport } from './copyBudget';

// What becomes of the copies when a session ends (restore spec, Ruling 7). They belong to the account that the database on this
// phone belongs to, which the session keeps by its user id, and go when that data goes.

/** Shown without a sign-in, so it doesn't say what the data is. */
export const DATA_LEFT = "Some data couldn't be deleted from this phone. Try again.";

/** The same for pictures alone, after several tries. The name of each begins with its budget, so no other one takes it for its own (receiptFiles.ts). */
export const PHOTOS_LEFT =
  "Budget still couldn't delete some photos of receipts from this phone. You can go on without that. No other account sees or uploads them.";

/**
 * Deletes all copies, for good, the files that were shared, and the pictures of receipts, and says what is left: only `photos`, or
 * other `data` too. Null when nothing is. Without the phone's module there are none.
 */
export async function dropCopies(): Promise<'photos' | 'data' | null> {
  const drop = async (work: () => Promise<boolean>) => work().catch(() => false);
  const folder = await documentsFolder().catch(() => null);
  if (!folder) return null;
  const copies = await drop(async () => deleteAllCopies(folder));
  const photos = await drop(deleteReceiptFiles);
  if (!(await drop(deleteSharedFiles)) || !copies) return 'data';
  return photos ? null : 'photos';
}

/**
 * The session ended on its own. Changes that weren't sent, such as a whole restored budget, are now only in the database, so the
 * present budget is saved as a copy. It takes the place of older ones made for this reason, and isn't made when the newest copy
 * already holds this budget: with an expired login this runs each time the app opens offline. A copy made for a restore that isn't
 * uploaded yet never goes for it; when there are only such, none is made. Never throws.
 */
export async function saveUnsentBudget(db: Db, budgetId: string | null): Promise<void> {
  try {
    if (!budgetId || (await readOutbox(db, 1)).length === 0) return;
    const folder = await documentsFolder();
    const needed = await neededCopies(db);
    const there = listCopies(folder).map((c) => c.name);
    if (there.filter((n) => needed.includes(n)).length >= COPIES_KEPT) return;
    const now = new Date();
    const text = await exportOf(await readBudget(db, budgetId), now);
    const newest = there.find((n) => !openCopies.has(n));
    if (newest && (await folder.read(newest).then((read) => holdsSame(read, text)).catch(() => false))) return;
    const name = await saveExport(folder, text, now, 'sign-out');
    const names = listCopies(folder).map((c) => c.name);
    // Newest first. One from later than this, by a clock that was set back since, counts as an ordinary copy.
    for (const old of names.slice(names.indexOf(name) + 1)) if (isSignOutCopy(old)) folder.delete(old);
    pruneCopies(folder, name, [...needed, ...openCopies]);
  } catch {
    console.warn('The unsent budget could not be saved as a copy.'); // the cause can hold rows
  }
}

/** Whether a restored budget waits to be uploaded, in whole or in part. The mark goes with the first upload that finds nothing left. */
export const isRestoreUnsent = async (db: Db): Promise<boolean> => (await isRestoreWaiting(db)) && (await readOutbox(db, 1)).length > 0;

/** What a sign-out by choice takes with it besides unsent changes. When this can't be read, the sign-out goes on without it. */
export async function signOutLosses(db: Db): Promise<{ copies: number; isRestoreUnsent: boolean }> {
  const [copies, unsent] = await Promise.all([
    documentsFolder().then((folder) => listCopies(folder).length).catch(() => 0),
    isRestoreUnsent(db).catch(() => false),
  ]);
  return { copies, isRestoreUnsent: unsent };
}
