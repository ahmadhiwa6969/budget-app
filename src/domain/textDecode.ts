export type TextEncodingName = 'utf-8' | 'utf-16le' | 'utf-16be' | 'windows-1256';

/**
 * Bytes → text, in pure TS (no TextDecoder). UTF-16LE/BE when a BOM says so; UTF-8 when a UTF-8
 * BOM says so (BOM stripped, invalid bytes → U+FFFD) or the bytes are valid UTF-8; otherwise
 * Windows-1256, the Arabic ANSI code page Excel on Arabic Windows uses for "CSV (Comma delimited)".
 */
export function decodeBytes(bytes: Uint8Array): { text: string; encoding: TextEncodingName } {
  if (bytes.length >= 2 && bytes[0] === 0xff && bytes[1] === 0xfe) return { text: utf16(bytes, true), encoding: 'utf-16le' };
  if (bytes.length >= 2 && bytes[0] === 0xfe && bytes[1] === 0xff) return { text: utf16(bytes, false), encoding: 'utf-16be' };
  if (bytes.length >= 3 && bytes[0] === 0xef && bytes[1] === 0xbb && bytes[2] === 0xbf) {
    return { text: utf8(bytes, 3).text, encoding: 'utf-8' };
  }
  const decoded = utf8(bytes, 0);
  if (decoded.valid) return { text: decoded.text, encoding: 'utf-8' };
  return { text: windows1256(bytes), encoding: 'windows-1256' };
}

/** {@link decodeBytes} without the encoding name. */
export function decodeText(bytes: Uint8Array): string {
  return decodeBytes(bytes).text;
}

/** Windows-1256 code points for bytes 0x80–0xFF (0x00–0x7F are ASCII). */
const WINDOWS_1256 = [
  0x20ac, 0x067e, 0x201a, 0x0192, 0x201e, 0x2026, 0x2020, 0x2021,
  0x02c6, 0x2030, 0x0679, 0x2039, 0x0152, 0x0686, 0x0698, 0x0688,
  0x06af, 0x2018, 0x2019, 0x201c, 0x201d, 0x2022, 0x2013, 0x2014,
  0x06a9, 0x2122, 0x0691, 0x203a, 0x0153, 0x200c, 0x200d, 0x06ba,
  0x00a0, 0x060c, 0x00a2, 0x00a3, 0x00a4, 0x00a5, 0x00a6, 0x00a7,
  0x00a8, 0x00a9, 0x06be, 0x00ab, 0x00ac, 0x00ad, 0x00ae, 0x00af,
  0x00b0, 0x00b1, 0x00b2, 0x00b3, 0x00b4, 0x00b5, 0x00b6, 0x00b7,
  0x00b8, 0x00b9, 0x061b, 0x00bb, 0x00bc, 0x00bd, 0x00be, 0x061f,
  0x06c1, 0x0621, 0x0622, 0x0623, 0x0624, 0x0625, 0x0626, 0x0627,
  0x0628, 0x0629, 0x062a, 0x062b, 0x062c, 0x062d, 0x062e, 0x062f,
  0x0630, 0x0631, 0x0632, 0x0633, 0x0634, 0x0635, 0x0636, 0x00d7,
  0x0637, 0x0638, 0x0639, 0x063a, 0x0640, 0x0641, 0x0642, 0x0643,
  0x00e0, 0x0644, 0x00e2, 0x0645, 0x0646, 0x0647, 0x0648, 0x00e7,
  0x00e8, 0x00e9, 0x00ea, 0x00eb, 0x0649, 0x064a, 0x00ee, 0x00ef,
  0x064b, 0x064c, 0x064d, 0x064e, 0x00f4, 0x064f, 0x0650, 0x00f7,
  0x0651, 0x00f9, 0x0652, 0x00fb, 0x00fc, 0x200e, 0x200f, 0x06d2,
];

function windows1256(bytes: Uint8Array): string {
  const out = new Units();
  for (let i = 0; i < bytes.length; i++) out.push(bytes[i] < 0x80 ? bytes[i] : WINDOWS_1256[bytes[i] - 0x80]);
  return out.toString();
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

function utf8(bytes: Uint8Array, start: number): { text: string; valid: boolean } {
  const out = new Units();
  let valid = true;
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
      valid = false;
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
      valid = false;
      i += j <= need ? j : need + 1;
      continue;
    }
    out.pushCodePoint(cp);
    i += need + 1;
  }
  return { text: out.toString(), valid };
}
