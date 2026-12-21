/**
 * Device file pick for the Money Lover import: the system document picker, then the file's bytes.
 * The native modules load on demand, so Jest and the web bundle never load them.
 */
import { FILE_TOO_BIG, MAX_IMPORT_BYTES } from './importLimit';

export { FILE_TOO_BIG, MAX_IMPORT_BYTES };

export type PickedFile = { name: string; bytes: Uint8Array };

/** The part of expo-file-system's File that reading the picker's cached copy needs. */
export type CachedCopy = { bytes(): Promise<Uint8Array>; delete(): void };

/**
 * The bytes of the picker's cached copy (refused before reading when `size` is over the cap). The copy
 * is then deleted, best effort, so a financial CSV does not stay in the app cache.
 */
export async function readPickedCopy(file: CachedCopy, size: number | undefined): Promise<Uint8Array> {
  try {
    if (size !== undefined && size > MAX_IMPORT_BYTES) throw new Error(FILE_TOO_BIG);
    // File.bytes() (expo-file-system 58) gives the file's own bytes; arrayBuffer() would hand back
    // bytes.buffer, which could hold more than the file if native ever returned an offset view.
    return await file.bytes();
  } finally {
    try {
      file.delete();
    } catch {
      // Already gone, or the cache is not ours to clean: the OS clears it eventually.
    }
  }
}

/** The picked file, or null when the pick was cancelled. A file over the cap is refused before it is read. */
export async function pickFile(): Promise<PickedFile | null> {
  const { getDocumentAsync } = await import('expo-document-picker');
  const result = await getDocumentAsync({ type: ['text/*', 'application/*'], copyToCacheDirectory: true });
  const asset = result.canceled ? undefined : result.assets?.[0];
  if (!asset) return null;
  const { File } = await import('expo-file-system');
  const bytes = await readPickedCopy(new File(asset.uri), asset.size);
  return { name: asset.name, bytes };
}
