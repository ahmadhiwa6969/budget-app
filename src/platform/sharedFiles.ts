/**
 * Files that go to another app through the phone's share sheet: exports and copies of the budget. They are written to the app's
 * cache. The other app may read one long after the sheet has closed, so it isn't deleted right away, but at a later export, and
 * at sign-out.
 */
import { utf8Length, wellFormed } from '../domain/utf8';
import { loadFileSystem, loadSharing } from './nativeFiles';
import { isCopyName } from './restoreCopies';

export const NOT_SAVED = "The file couldn't be saved on this phone, so nothing was shared. Free some space and try again.";
/** How long another app has to read a file. */
const READING_MS = 3_600_000;

const isShared = (name: string) => /^(budget|transactions|search)-\d{4}-\d{2}-\d{2}\.(json|csv)$/.test(name) || isCopyName(name);

/** False when one is still there. */
async function deleteShared(isDue: (changedAt: number) => boolean): Promise<boolean> {
  const { Paths } = await loadFileSystem();
  let isClean = true;
  for (const entry of Paths.cache.list())
    if (isShared(entry.name))
      try {
        if (isDue(entry.info().modificationTime ?? 0)) entry.delete();
      } catch {
        isClean = false;
      }
  return isClean;
}

/** For sign-out. False when one could not be deleted; the others are deleted all the same. */
export const deleteSharedFiles = (): Promise<boolean> => deleteShared(() => true);

/** Writes the file, checks that it is whole, and only then opens the share sheet. */
export async function shareOnPhone(name: string, content: string, mime: string): Promise<void> {
  const { File, Paths } = await loadFileSystem();
  await deleteShared((at) => Date.now() - at > READING_MS).catch(() => false);
  const file = new File(Paths.cache, name);
  // The phone would make another character of half an emoji, of another size.
  const text = wellFormed(content);
  try {
    file.create({ overwrite: true });
    await file.write(text);
    if (file.size !== utf8Length(text)) throw new Error('The file is not whole.');
  } catch {
    try {
      file.delete();
    } catch {
      /* there is none, or a later export deletes it */
    }
    throw new Error(NOT_SAVED); // the cause names a path of the phone
  }
  const Sharing = await loadSharing();
  await Sharing.shareAsync(file.uri, { mimeType: mime, dialogTitle: name });
}
