import type { Repository, TableName } from '../../data/repository';
import { readBudget, sameBudget } from '../../data/restore';
import { createSqliteRepository, type Db, getSetting, readOutbox, setSetting } from '../../data/sqliteRepository';
import { readBackup } from '../../domain/backup';
import type { Budget } from '../../domain/types';
import { exportJson } from '../../platform/export';
import { type CopyFolder, deleteAllCopies, documentsFolder, listCopies, saveCopy } from '../../platform/restoreCopies';

// What becomes of the copies when a session ends (restore spec, Ruling 7). They belong to the account that the database on this
// phone belongs to, which the session keeps by its user id, and go when that data goes.

/** Shown without a sign-in, so it doesn't say what the data is. */
export const DATA_LEFT = "Some data couldn't be deleted from this phone. Try again.";
/** '1' once the unsent budget was saved because a session ended, until somebody signs in. */
export const KEY_UNSENT_SAVED = 'restore.unsentSaved';

/** Deletes all copies, for good. False when one is left. Without the folder there are none, since they are made in it. */
export async function dropCopies(): Promise<boolean> {
  let folder: CopyFolder;
  try {
    folder = await documentsFolder();
  } catch {
    return true;
  }
  try {
    return deleteAllCopies(folder);
  } catch {
    return false;
  }
}

/**
 * The session ended on its own. Changes that weren't sent, such as a whole restored budget, are now only in the database, so the
 * present budget is saved as a copy; once, however often the app is opened before the next sign-in. Never throws.
 */
export async function saveUnsentBudget(db: Db, budgetId: string | null): Promise<void> {
  try {
    if (!budgetId || (await readOutbox(db, 1)).length === 0 || (await getSetting(db, KEY_UNSENT_SAVED)) === '1') return;
    const rows = await readBudget(db, budgetId);
    const now = new Date();
    const text = await exportJson({ list: async (t: TableName) => rows[t] } as unknown as Repository, now);
    await saveCopy(
      await documentsFolder(),
      text,
      async (read) => {
        const copy = await readBackup(read);
        // As for the copy before a restore: engines write half an emoji differently.
        if (read !== text && !sameBudget(copy.rows, (await readBackup(text)).rows)) throw new Error('The copy differs.');
      },
      now,
    );
    await setSetting(db, KEY_UNSENT_SAVED, '1');
  } catch {
    console.warn('The unsent budget could not be saved as a copy.'); // the cause can hold rows
  }
}

/**
 * Whether a restored budget waits to be uploaded, in whole or in part. A restore gives all rows the same time, the budget's own
 * row too; no other write gives one to two rows.
 */
export async function isRestoreUnsent(db: Db, budgetId: string): Promise<boolean> {
  const budget = await createSqliteRepository(db, budgetId).get<Budget & { updatedAt: string }>('budgets', budgetId);
  return !!budget && (await readOutbox(db, 1e6)).some((e) => e.updatedAt === budget.updatedAt && e.table !== 'budgets');
}

/** What a sign-out by choice takes with it besides unsent changes. When this can't be read, the sign-out goes on without it. */
export async function signOutLosses(db: Db, budgetId: string): Promise<{ copies: number; isRestoreUnsent: boolean }> {
  const [copies, unsent] = await Promise.all([
    documentsFolder().then((folder) => listCopies(folder).length).catch(() => 0),
    isRestoreUnsent(db, budgetId).catch(() => false),
  ]);
  return { copies, isRestoreUnsent: unsent };
}
