import { PHOTO_TOO_BIG } from '../data/receiptStore';
import { cleanJpeg } from '../domain/jpeg';
import { RECEIPT_MAX_BYTES } from '../domain/receipts';
import { loadImageManipulator } from './nativeFiles';

export const PHOTO_UNREADABLE = "This photo couldn't be read. Try again, or choose another one.";

/** The first is nearly always enough: under 400 KB. The last can't be over the limit, whatever is on it. */
const STEPS = [
  { max: 1600, quality: 0.7 },
  { max: 1600, quality: 0.5 },
  { max: 1200, quality: 0.5 },
  { max: 800, quality: 0.4 },
];

/** `uri` shows it until discard(), which deletes what is behind it. */
export type PreparedPhoto = { bytes: Uint8Array; width: number; height: number; uri: string; discard(): void };

/** The files that the resizer writes. */
export type SmallFiles = { read(uri: string): Promise<Uint8Array>; drop(uri: string): void };

/**
 * A small JPEG of the picture at `uri`, the right way up and without place or camera details. The limits go with the loading, not
 * into a later resize: only then is a photo of 200 megapixels made small while it is decoded, instead of filling the memory first.
 */
export async function shrinkPhoto(uri: string, { read, drop }: SmallFiles): Promise<PreparedPhoto> {
  const { ImageManipulator, SaveFormat } = await loadImageManipulator();
  for (const { max, quality } of STEPS) {
    const context = ImageManipulator.manipulate(uri, { maxWidth: max, maxHeight: max });
    let saved;
    try {
      const image = await context.renderAsync();
      try {
        saved = await image.saveAsync({ format: SaveFormat.JPEG, compress: quality });
      } finally {
        image.release();
      }
    } finally {
      context.release();
    }
    const small = saved;
    const discard = () => drop(small.uri);
    try {
      const bytes = cleanJpeg(await read(small.uri));
      if (!bytes) throw new Error(PHOTO_UNREADABLE); // cut off: the disk was full
      if (bytes.length <= RECEIPT_MAX_BYTES) return { bytes, width: small.width, height: small.height, uri: small.uri, discard };
    } catch (e) {
      discard();
      throw e;
    }
    discard();
  }
  throw new Error(PHOTO_TOO_BIG);
}
