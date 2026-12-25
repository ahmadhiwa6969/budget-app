/** Web file pick for the Money Lover import: a hidden file input, then the file's bytes. */
import { chooseFile } from './chooseFile';
import { FILE_TOO_BIG, MAX_IMPORT_BYTES } from './importLimit';

export { FILE_TOO_BIG, MAX_IMPORT_BYTES };

export type PickedFile = { name: string; bytes: Uint8Array };

/** The picked file, or null when the pick was cancelled. A file over the cap is refused before it is read. */
export async function pickFile(): Promise<PickedFile | null> {
  const file = await chooseFile('.csv,text/csv');
  if (!file) return null;
  if (file.size > MAX_IMPORT_BYTES) throw new Error(FILE_TOO_BIG);
  return { name: file.name, bytes: new Uint8Array(await file.arrayBuffer()) };
}
