/**
 * Choosing a backup file on the phone (restore spec, Ruling 5). Apart from the import's picker, which has a lower limit and
 * accepts other encodings. The native modules load on demand, so Jest and the web bundle never load them.
 */
import { BACKUP_TOO_BIG, BackupError, MAX_BACKUP_BYTES } from '../domain/backup';
import { pacer } from '../domain/pacer';
import { decodeUtf8 } from '../domain/utf8';
import type { CachedCopy } from './pickFile';

export type CachedBackup = CachedCopy & { readonly size: number };

/**
 * The text of the picker's cached copy, which is then deleted. `size` is what the picker says; not every app that offers
 * files gives one, so the copy's own size counts too. After a byte that isn't UTF-8 the text ends with a character 0: JSON
 * never holds one, so `readBackup` refuses the file and says whether it was a backup.
 */
export async function readBackupFile(file: CachedBackup, size: number | undefined): Promise<string> {
  try {
    if (Math.max(size ?? 0, file.size) > MAX_BACKUP_BYTES) throw new BackupError(BACKUP_TOO_BIG);
    const { text, isValid } = await decodeUtf8(await file.bytes(), pacer());
    return isValid ? text : `${text}\0`;
  } finally {
    try {
      file.delete();
    } catch {
      // Already gone, or the cache is not ours to clean: the OS clears it eventually.
    }
  }
}

/**
 * The text of the file that the owner chooses, or null when they choose none. `onChosen` is waited for before the file is read.
 * Every type is offered: apps that pass files on give a backup all kinds of types.
 */
export async function pickBackup(onChosen: () => Promise<void>): Promise<string | null> {
  const { getDocumentAsync } = await import('expo-document-picker');
  const result = await getDocumentAsync({ type: '*/*', copyToCacheDirectory: true });
  const asset = result.canceled ? undefined : result.assets?.[0];
  if (!asset) return null;
  await onChosen();
  const { File } = await import('expo-file-system');
  return readBackupFile(new File(asset.uri), asset.size);
}
