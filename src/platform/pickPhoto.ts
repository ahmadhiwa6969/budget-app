/**
 * Taking or choosing a photo on the phone. Choosing goes through Android's own photo picker, which needs no permission. The picker and
 * the resizer both leave files in the app's cache; those of the whole photo never outlive the call.
 */
import { PHOTO_TOO_BIG } from '../data/receiptStore';
import { loadFileSystem, loadImagePicker } from './nativeFiles';
import { PHOTO_UNREADABLE, type PreparedPhoto, shrinkPhoto } from './shrinkPhoto';

export { PHOTO_UNREADABLE, type PreparedPhoto };
export const CAMERA_FAILED = "The camera couldn't be opened. Try again, or choose a photo.";

export type PhotoSource = 'camera' | 'library';
export type PickResult = { state: 'picked'; photo: PreparedPhoto } | { state: 'cancelled' } | { state: 'refused'; canAskAgain: boolean };

/** Folders of the two packages in the cache. Nothing else of the app uses them. */
const FOLDERS = ['ImagePicker', 'ImageManipulator'];
/** The names of the small files that are still shown. */
const shown = new Set<string>();
const nameOf = (uri: string) => uri.slice(uri.lastIndexOf('/') + 1);
let picking = 0;

/** After a pick, and once when the app starts: Android may have closed it while the camera was open. */
export async function deletePhotoTemps(): Promise<void> {
  const { Directory, Paths } = await loadFileSystem();
  if (picking > 0) return;
  for (const name of FOLDERS) {
    const dir = new Directory(Paths.cache, name);
    if (!dir.exists) continue;
    for (const entry of dir.list())
      if (!shown.has(entry.name))
        try {
          entry.delete();
        } catch {
          /* the next time, or Android clears its cache */
        }
  }
}

/** `onOpen`: the camera or the picker opens now, and nothing more is asked. Throws only words for the owner. */
export async function pickPhoto(source: PhotoSource, onOpen: () => void): Promise<PickResult> {
  let uri: string | undefined;
  picking++;
  try {
    const picker = await loadImagePicker();
    if (source === 'camera') {
      const { granted, canAskAgain } = await picker.requestCameraPermissionsAsync();
      if (!granted) return { state: 'refused', canAskAgain };
    }
    onOpen();
    // Quality 1 copies the file as it is. Any other makes the picker load the whole photo into memory.
    const launch = source === 'camera' ? picker.launchCameraAsync : picker.launchImageLibraryAsync;
    const result = await launch({ mediaTypes: ['images'], quality: 1 });
    uri = result.canceled ? undefined : result.assets[0]?.uri;
    if (!uri) return { state: 'cancelled' };
    const { File } = await loadFileSystem();
    const drop = (small: string) => {
      shown.delete(nameOf(small));
      try {
        new File(small).delete();
      } catch {
        /* it is gone, or deletePhotoTemps() does it */
      }
    };
    const photo = await shrinkPhoto(uri, { read: (small) => new File(small).bytes(), drop });
    shown.add(nameOf(photo.uri));
    return { state: 'picked', photo };
  } catch (e) {
    if (e instanceof Error && e.message === PHOTO_TOO_BIG) throw e;
    throw new Error(source === 'camera' && !uri ? CAMERA_FAILED : PHOTO_UNREADABLE); // the cause can name a path
  } finally {
    picking--;
    await deletePhotoTemps().catch(() => {});
  }
}
