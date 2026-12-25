/** Choosing a photo in the browser, which has no camera of its own here. The browser's own drawing makes it small and turns it upright. */
import { PHOTO_TOO_BIG } from '../data/receiptStore';
import { chooseFile } from './chooseFile';
import type { PhotoSource, PickResult } from './pickPhoto';
import { PHOTO_UNREADABLE, type PreparedPhoto, shrinkPhoto } from './shrinkPhoto';

/** `onOpen`: a file is chosen. A browser may never say that none was. Throws only words for the owner. */
export async function pickPhoto(_source: PhotoSource, onOpen: () => void): Promise<PickResult> {
  const file = await chooseFile('image/*');
  if (!file) return { state: 'cancelled' };
  onOpen();
  const whole = URL.createObjectURL(file);
  try {
    const read = async (uri: string) => new Uint8Array(await (await fetch(uri)).arrayBuffer());
    return { state: 'picked', photo: await shrinkPhoto(whole, { read, drop: (uri) => URL.revokeObjectURL(uri) }) };
  } catch (e) {
    throw e instanceof Error && e.message === PHOTO_TOO_BIG ? e : new Error(PHOTO_UNREADABLE);
  } finally {
    URL.revokeObjectURL(whole);
  }
}

/** The browser has no files to delete, and keeps no unfinished payment. */
export async function deletePhotoTemps(): Promise<void> {}
export const holdPhotoSweeps = () => async () => {};
export async function forgetPhotoTemps(): Promise<void> {}
export const photoFileName = (uri: string) => uri;
export function keepPhotoTemps(_form: object, _names: string[]): void {}
export async function keepOnlyPhotoTemps(_names: string[]): Promise<void> {}
export async function openPhotoTemp(_photo: { file: string; width: number; height: number }): Promise<PreparedPhoto | null> {
  return null;
}
export async function pendingPhoto(): Promise<PreparedPhoto | null> {
  return null;
}
