/**
 * Device file pick for the Money Lover import: the system document picker, then the file's bytes.
 * The native modules load on demand, so Jest and the web bundle never load them.
 */
import { FILE_TOO_BIG, MAX_IMPORT_BYTES } from './importLimit';

export { FILE_TOO_BIG, MAX_IMPORT_BYTES };

export type PickedFile = { name: string; bytes: Uint8Array };

/** The picked file, or null when the pick was cancelled. A file over the cap is refused before it is read. */
export async function pickFile(): Promise<PickedFile | null> {
  const { getDocumentAsync } = await import('expo-document-picker');
  const result = await getDocumentAsync({ type: ['text/*', 'application/*'], copyToCacheDirectory: true });
  const asset = result.canceled ? undefined : result.assets?.[0];
  if (!asset) return null;
  if (asset.size !== undefined && asset.size > MAX_IMPORT_BYTES) throw new Error(FILE_TOO_BIG);
  const { File } = await import('expo-file-system');
  // File.bytes() is not in expo-file-system 58.0.17; arrayBuffer() is.
  const bytes = new Uint8Array(await new File(asset.uri).arrayBuffer());
  return { name: asset.name, bytes };
}
