import type { Repository, TableName } from '../../data/repository';
import { sameBudget } from '../../data/restore';
import { type Db, getSetting, isRestoreWaiting, setSetting } from '../../data/sqliteRepository';
import { type BackupRows, readBackup } from '../../domain/backup';
import { exportJson } from '../../platform/export';
import { type CopyFolder, type CopyReason, saveCopy } from '../../platform/restoreCopies';

/** Names of the copies made for restores that may not be uploaded yet, one per line. It counts only while one waits. */
const KEY_NEEDED = 'restore.copies';

/** Copies of restores that are still being decided on: they go when the owner gives up. After a crash none is open. */
export const openCopies = new Set<string>();

/** Whether a copy that was read holds the same budget as `written`, an export made here. Throws when it isn't a whole one. */
export async function holdsSame(read: string, written: string): Promise<boolean> {
  // Engines write half an emoji differently. Then the text differs, and the rows still have to be the same.
  return sameBudget((await readBackup(read)).rows, (await readBackup(written)).rows);
}

/** The export of these rows, read back as JSON to be sure that every value is in it. */
export async function exportOf(rows: BackupRows, now: Date): Promise<string> {
  const text = await exportJson({ list: async (t: TableName) => rows[t] } as unknown as Repository, now);
  if (!sameBudget(rows, JSON.parse(text) as BackupRows)) throw new Error('The export differs from the budget.');
  return text;
}

/** Saves an export as a copy, which counts only when the file was read back and is whole. Returns its name. */
export function saveExport(folder: CopyFolder, text: string, now: Date, reason: CopyReason): Promise<string> {
  const prove = async (read: string) => {
    if (read === text) await readBackup(read);
    else if (!(await holdsSame(read, text))) throw new Error('The copy differs.');
  };
  return saveCopy(folder, text, prove, now, reason);
}

/** The copies made for restores that aren't uploaded completely: the server may hold half of what is in them, and nobody the rest. */
export async function neededCopies(db: Db): Promise<string[]> {
  if (!(await isRestoreWaiting(db))) return [];
  return ((await getSetting(db, KEY_NEEDED)) ?? '').split('\n').filter(Boolean);
}

/** Called before the restore that `name` was made for, so that closing the app at any moment leaves it noted. */
export async function noteNeeded(db: Db, name: string): Promise<void> {
  const before = await neededCopies(db);
  await setSetting(db, KEY_NEEDED, [...before.filter((n) => n !== name), name].join('\n'));
}
