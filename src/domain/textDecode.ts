/** Bytes → string, in pure TS (no TextDecoder). UTF-16LE/BE when a BOM says so, else UTF-8 (BOM stripped, invalid bytes → U+FFFD). */
export function decodeText(bytes: Uint8Array): string {
  if (bytes.length >= 2 && bytes[0] === 0xff && bytes[1] === 0xfe) return utf16(bytes, true);
  if (bytes.length >= 2 && bytes[0] === 0xfe && bytes[1] === 0xff) return utf16(bytes, false);
  const start = bytes.length >= 3 && bytes[0] === 0xef && bytes[1] === 0xbb && bytes[2] === 0xbf ? 3 : 0;
  return utf8(bytes, start);
}

const REPLACEMENT = 0xfffd;

class Units {
  private parts: string[] = [];
  private buf: number[] = [];
  push(u: number) {
    this.buf.push(u);
    if (this.buf.length >= 8192) this.flush();
  }
  pushCodePoint(c: number) {
    if (c < 0x10000) this.push(c);
    else {
      const v = c - 0x10000;
      this.push(0xd800 + (v >> 10));
      this.push(0xdc00 + (v & 0x3ff));
    }
  }
  private flush() {
    this.parts.push(String.fromCharCode.apply(null, this.buf));
    this.buf = [];
  }
  toString() {
    this.flush();
    return this.parts.join('');
  }
}

function utf16(bytes: Uint8Array, little: boolean): string {
  const out = new Units();
  let i = 2;
  for (; i + 1 < bytes.length; i += 2) out.push(little ? bytes[i] | (bytes[i + 1] << 8) : (bytes[i] << 8) | bytes[i + 1]);
  if (i < bytes.length) out.push(REPLACEMENT); // odd trailing byte
  return out.toString();
}

function utf8(bytes: Uint8Array, start: number): string {
  const out = new Units();
  let i = start;
  while (i < bytes.length) {
    const b = bytes[i];
    if (b < 0x80) {
      out.push(b);
      i++;
      continue;
    }
    // Lead byte: sequence length, payload bits, and the smallest code point it may encode (no overlongs).
    let need: number, cp: number, min: number;
    if (b >= 0xc2 && b <= 0xdf) [need, cp, min] = [1, b & 0x1f, 0x80];
    else if (b >= 0xe0 && b <= 0xef) [need, cp, min] = [2, b & 0x0f, 0x800];
    else if (b >= 0xf0 && b <= 0xf4) [need, cp, min] = [3, b & 0x07, 0x10000];
    else {
      out.push(REPLACEMENT);
      i++;
      continue;
    }
    let j = 1;
    for (; j <= need; j++) {
      const c = bytes[i + j];
      if (c === undefined || (c & 0xc0) !== 0x80) break;
      cp = (cp << 6) | (c & 0x3f);
    }
    if (j <= need || cp < min || cp > 0x10ffff || (cp >= 0xd800 && cp <= 0xdfff)) {
      // Malformed: one replacement for the bytes consumed — the whole sequence when it was complete
      // (overlong or surrogate), else up to the first byte that did not continue it.
      out.push(REPLACEMENT);
      i += j <= need ? j : need + 1;
      continue;
    }
    out.pushCodePoint(cp);
    i += need + 1;
  }
  return out.toString();
}
