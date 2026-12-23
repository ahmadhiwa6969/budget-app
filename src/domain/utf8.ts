import type { Pause } from './pacer';

/** Characters per piece: few enough for the arguments of one call, in Hermes too. */
const PIECE = 8192;

/**
 * Strict UTF-8 to text. At the first wrong byte it stops: `text` is what came before it, `isValid` is false. A byte order mark
 * at the start is left out. In plain TypeScript, as strict as a TextDecoder with `fatal`, which not every engine is known to have.
 */
export async function decodeUtf8(bytes: Uint8Array, pause: Pause = async () => {}): Promise<{ text: string; isValid: boolean }> {
  const length = bytes.length;
  const pieces: string[] = [];
  const units = new Uint16Array(PIECE);
  let isValid = true;
  let i = length >= 3 && bytes[0] === 0xef && bytes[1] === 0xbb && bytes[2] === 0xbf ? 3 : 0;
  while (i < length && isValid) {
    let n = 0;
    // A character outside the first 65,536 takes two places.
    while (i < length && n < PIECE - 1) {
      const a = bytes[i];
      if (a < 0x80) {
        units[n++] = a;
        i++;
        continue;
      }
      const size = a >= 0xc2 && a <= 0xdf ? 2 : a >= 0xe0 && a <= 0xef ? 3 : a >= 0xf0 && a <= 0xf4 ? 4 : 0;
      let code = size === 2 ? a & 0x1f : size === 3 ? a & 0x0f : a & 0x07;
      isValid = size > 0 && i + size <= length;
      for (let j = 1; isValid && j < size; j++) {
        const b = bytes[i + j];
        isValid = (b & 0xc0) === 0x80;
        code = (code << 6) | (b & 0x3f);
      }
      // Longer than needed, half of a pair, or past the last character there is.
      if ((size === 3 && (code < 0x800 || (code >= 0xd800 && code <= 0xdfff))) || (size === 4 && (code < 0x10000 || code > 0x10ffff))) isValid = false;
      if (!isValid) break;
      if (size === 4) {
        units[n++] = 0xd800 + ((code - 0x10000) >> 10);
        units[n++] = 0xdc00 + ((code - 0x10000) & 0x3ff);
      } else units[n++] = code;
      i += size;
    }
    pieces.push(String.fromCharCode.apply(null, units.subarray(0, n) as unknown as number[]));
    await pause();
  }
  return { text: pieces.join(''), isValid };
}

/** The text with a replacement character for each half of a pair that stands alone. */
export const wellFormed = (text: string): string =>
  text.replace(/[\uD800-\uDBFF][\uDC00-\uDFFF]|[\uD800-\uDFFF]/g, (m) => (m.length === 2 ? m : '\uFFFD'));

/** How many bytes a well-formed text has as UTF-8. */
export function utf8Length(text: string): number {
  let bytes = 0;
  for (let i = 0; i < text.length; i++) {
    const c = text.charCodeAt(i);
    bytes += c < 0x80 ? 1 : c < 0x800 || (c >= 0xd800 && c <= 0xdfff) ? 2 : 3; // half of a pair: 2 of its 4
  }
  return bytes;
}
