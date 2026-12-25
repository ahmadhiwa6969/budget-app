import { isJpeg } from './receipts';

const [START_OF_SCAN, END] = [0xda, 0xd9];
const ICC = [...'ICC_PROFILE\0'].map((c) => c.charCodeAt(0));

/** APP0 is JFIF and APP14 says how colours are stored; APP2 can hold the colour profile. In the others, and in comments, are the details. */
function isDetail(marker: number, body: Uint8Array): boolean {
  if (marker === 0xe2) return !ICC.every((c, i) => body[i] === c);
  return marker === 0xfe || (marker > 0xe0 && marker <= 0xef && marker !== 0xee);
}

/**
 * The same picture without what a file can say about it: place, time, camera (EXIF), text, a second picture behind the first. An
 * encoder that starts from pixels writes none of that, but newer Androids add some of their own. Null when it isn't a whole JPEG.
 */
export function cleanJpeg(bytes: Uint8Array): Uint8Array | null {
  if (!isJpeg(bytes)) return null;
  const parts = [bytes.subarray(0, 2)];
  let hasPicture = false;
  let at = 2;
  while (bytes[at] === 0xff) {
    const marker = bytes[at + 1];
    if (marker === 0xff) {
      at++; // filling
      continue;
    }
    if (marker === END) {
      if (!hasPicture) return null;
      parts.push(bytes.subarray(at, at + 2));
      return join(parts);
    }
    const body = at + 4;
    let end = at + 2 + ((bytes[at + 2] << 8) | bytes[at + 3]);
    if (!(end >= body && end <= bytes.length)) return null;
    if (marker === START_OF_SCAN) {
      hasPicture = true;
      // The picture itself goes on until a marker that is neither a stuffed byte, a restart nor filling.
      for (;;) {
        end = bytes.indexOf(0xff, end);
        if (end < 0) return null;
        const next = bytes[end + 1];
        if (next !== 0 && next !== 0xff && !(next >= 0xd0 && next <= 0xd7)) break;
        end += next === 0xff ? 1 : 2;
      }
    }
    if (!isDetail(marker, bytes.subarray(body, end))) parts.push(bytes.subarray(at, end));
    at = end;
  }
  return null;
}

function join(parts: Uint8Array[]): Uint8Array {
  const all = new Uint8Array(parts.reduce((sum, p) => sum + p.length, 0));
  let at = 0;
  for (const p of parts) {
    all.set(p, at);
    at += p.length;
  }
  return all;
}
