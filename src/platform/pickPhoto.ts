/**
 * Taking or choosing a photo on the phone. Choosing goes through Android's own photo picker, which needs no permission. The picker and
 * the resizer both leave files in the app's cache; those of the whole photo never outlive the call. The small ones stay as long as they
 * are shown, or belong to the unfinished payment that the phone keeps (features/transactions/draftPhotos.ts).
 */
import { PHOTO_TOO_BIG } from '../data/receiptStore';
import { cleanJpeg } from '../domain/jpeg';
import { loadFileSystem, loadImagePicker } from './nativeFiles';
import { PHOTO_UNREADABLE, type PreparedPhoto, shrinkPhoto } from './shrinkPhoto';

export { PHOTO_UNREADABLE, type PreparedPhoto };
export const CAMERA_FAILED = "The camera couldn't be opened. Try again, or choose a photo.";

export type PhotoSource = 'camera' | 'library';
export type PickResult = { state: 'picked'; photo: PreparedPhoto } | { state: 'cancelled' } | { state: 'refused'; canAskAgain: boolean };

/** Folders of the two packages in the cache. Nothing else of the app uses them. */
const SMALL = 'ImageManipulator';
const FOLDERS = ['ImagePicker', SMALL];
/** The names of the small files that are still shown. */
const shown = new Set<string>();
/** The names of the small files of the unfinished payment, as it is stored. */
let kept: ReadonlySet<string> = new Set();
/** The same for each open form, until its draft is written. */
const claims = new Map<object, string[]>();
const isKept = (name: string) => kept.has(name) || [...claims.values()].some((names) => names.includes(name));
export const photoFileName = (uri: string) => uri.slice(uri.lastIndexOf('/') + 1);
let picking = 0;
/** Counts the starts of the app: a camera of an earlier one never answers the call that opened it. */
let run = 0;
function forgetPicker(): void {
  run++;
  picking = 0;
}

/** Set while nothing may be deleted by a sweep. */
let hold: object | null = null;
/**
 * The app starts: until the unfinished payment and the picture that Android still has for it are read, what an earlier run left is not
 * swept. Returns what ends that, with a sweep; it does nothing once somebody else holds.
 */
export function holdPhotoSweeps(): () => Promise<void> {
  const mine = (hold = {});
  forgetPicker();
  return async () => {
    if (hold !== mine) return;
    hold = null;
    await deletePhotoTemps().catch(() => {});
  };
}

/** The owner's data goes: everything that isn't on the screen, at once. */
export async function forgetPhotoTemps(): Promise<void> {
  forgetPicker();
  kept = new Set();
  claims.clear();
  await sweep().catch(() => {});
}

/** The photos that `form` shows stay too, from now on: they are about to be written into the draft. None: it needs them no more. */
export function keepPhotoTemps(form: object, names: string[]): void {
  if (names.length) return void claims.set(form, names);
  if (claims.delete(form)) void deletePhotoTemps().catch(() => {});
}

/** Only these stay; the others are deleted, except those that are shown. */
export async function keepOnlyPhotoTemps(names: string[]): Promise<void> {
  if (names.length === kept.size && names.every((n) => kept.has(n))) return;
  kept = new Set(names);
  await deletePhotoTemps().catch(() => {});
}

/** After a pick, and once when the app starts: Android may have closed it while the camera was open. */
export async function deletePhotoTemps(): Promise<void> {
  if (!hold) await sweep();
}
async function sweep(): Promise<void> {
  const { Directory, Paths } = await loadFileSystem();
  if (picking > 0) return;
  for (const name of FOLDERS) {
    const dir = new Directory(Paths.cache, name);
    if (!dir.exists) continue;
    for (const entry of dir.list())
      if (!shown.has(entry.name) && !isKept(entry.name))
        try {
          entry.delete();
        } catch {
          /* the next time, or Android clears its cache */
        }
  }
}

type FileSystem = Awaited<ReturnType<typeof loadFileSystem>>;
const dropWith = ({ File }: Pick<FileSystem, 'File'>) => (small: string) => {
  shown.delete(photoFileName(small));
  if (isKept(photoFileName(small))) return;
  try {
    new File(small).delete();
  } catch {
    /* it is gone, or deletePhotoTemps() does it */
  }
};

async function makeSmall(uri: string): Promise<PreparedPhoto> {
  const files = await loadFileSystem();
  const photo = await shrinkPhoto(uri, { read: (small) => new files.File(small).bytes(), drop: dropWith(files) });
  shown.add(photoFileName(photo.uri));
  return photo;
}

/** A small photo that an earlier run of the app left for the unfinished payment. Null when it is gone or damaged. */
export async function openPhotoTemp({ file, width, height }: { file: string; width: number; height: number }): Promise<PreparedPhoto | null> {
  try {
    const files = await loadFileSystem();
    const found = new files.File(new files.Directory(files.Paths.cache, SMALL), file);
    if (!found.exists) return null;
    const bytes = cleanJpeg(await found.bytes());
    if (!bytes) return null;
    shown.add(file);
    const { uri } = found;
    return { bytes, width, height, uri, discard: () => dropWith(files)(uri) };
  } catch {
    return null;
  }
}

/** Android can give the answer of the camera that was open when it closed the app a moment after the start. */
const PENDING_WAIT_MS = 1000;

/** The picture that was being taken when Android closed the app, if it still delivers it. Never throws. */
export async function pendingPhoto(): Promise<PreparedPhoto | null> {
  const mine = run;
  picking++;
  try {
    const { getPendingResultAsync } = await loadImagePicker();
    let result = await getPendingResultAsync();
    if (!result) {
      await new Promise((r) => setTimeout(r, PENDING_WAIT_MS));
      result = await getPendingResultAsync();
    }
    const uri = result && 'assets' in result && !result.canceled ? result.assets[0]?.uri : undefined;
    return uri ? await makeSmall(uri) : null;
  } catch {
    return null;
  } finally {
    if (mine === run) picking--;
  }
}

/** `onOpen`: the camera or the picker opens now, and nothing more is asked. Throws only words for the owner. */
export async function pickPhoto(source: PhotoSource, onOpen: () => void): Promise<PickResult> {
  let uri: string | undefined;
  const mine = run;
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
    return { state: 'picked', photo: await makeSmall(uri) };
  } catch (e) {
    if (e instanceof Error && e.message === PHOTO_TOO_BIG) throw e;
    throw new Error(source === 'camera' && !uri ? CAMERA_FAILED : PHOTO_UNREADABLE); // the cause can name a path
  } finally {
    if (mine === run) picking--;
    await deletePhotoTemps().catch(() => {});
  }
}
