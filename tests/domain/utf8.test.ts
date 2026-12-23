import { decodeUtf8, utf8Length, wellFormed } from '../../src/domain/utf8';

/** What the standard says, by the decoder of Node: the text, or null when a byte is wrong. */
const standard = (bytes: Uint8Array): string | null => {
  try {
    return new TextDecoder('utf-8', { fatal: true }).decode(bytes);
  } catch {
    return null;
  }
};
async function same(bytes: Uint8Array) {
  const got = await decodeUtf8(bytes);
  const want = standard(bytes);
  if (got.isValid !== (want !== null) || (want !== null && got.text !== want)) throw new Error(`differs for ${Buffer.from(bytes.slice(0, 40)).toString('hex')}`);
}
const bytesOf = (...b: number[]) => Uint8Array.from(b);

test('reads what an export writes: Arabic, Kurdish, emoji, a byte order mark', async () => {
  const text = '{"name":"خبز 🍞 كوردى ڕۆژ é \uFFFD"}\r\n';
  const bytes = new TextEncoder().encode(text);
  expect(await decodeUtf8(bytes)).toEqual({ text, isValid: true });
  expect(await decodeUtf8(bytesOf(0xef, 0xbb, 0xbf, ...bytes))).toEqual({ text, isValid: true });
  expect(await decodeUtf8(bytesOf())).toEqual({ text: '', isValid: true });
});

test('a wrong byte ends the text; it is never replaced or read as another alphabet', async () => {
  expect(await decodeUtf8(bytesOf(0x7b, 0x41, 0xc7, 0x42))).toEqual({ text: '{A', isValid: false });
  expect(await decodeUtf8(bytesOf(0xff, 0xfe, 0x7b, 0))).toEqual({ text: '', isValid: false }); // UTF-16
});

test('agrees with the standard on every sequence of one and two bytes, and on the edges of three and four', async () => {
  for (let a = 0; a < 256; a++) {
    await same(bytesOf(a));
    for (let b = 0; b < 256; b++) await same(bytesOf(a, b));
  }
  const edges = [0x00, 0x41, 0x7f, 0x80, 0x8f, 0x90, 0x9f, 0xa0, 0xbf, 0xc0, 0xc2, 0xed, 0xf4, 0xff];
  for (let a = 0xe0; a < 256; a++)
    for (const b of edges) for (const c of edges) {
      await same(bytesOf(a, b, c));
      for (const d of edges) await same(bytesOf(a, b, c, d));
    }
});

test('agrees with the standard on long texts, also where a character lies across the pieces it works in', async () => {
  const unit = new TextEncoder().encode('abc خ€🍞');
  const long = new Uint8Array(40_000);
  for (let shift = 0; shift < 4; shift++) {
    long.fill(0x20);
    for (let i = shift; i + unit.length <= long.length; i += unit.length) long.set(unit, i);
    await same(long);
    for (const at of [0, 8190, 8191, 8192, 8193, 16_384, 39_999]) {
      const hurt = long.slice();
      hurt[at] ^= 0x80;
      await same(hurt);
      await same(long.slice(0, at)); // cut off
    }
  }
});

test('lets the app draw while it reads', async () => {
  const pause = jest.fn(async () => undefined);
  await decodeUtf8(new Uint8Array(1_000_000).fill(0x41), pause);
  expect(pause.mock.calls.length).toBeGreaterThan(50);
});

test('the size of a text, and halves of pairs made whole, as the platform does it', () => {
  for (const text of ['', 'a\0\x7f\x80\u07ff\u0800\uffff', 'بطاقة 🍞', '\ud83c', 'x\udf5e\ud83c\ud83c\udf5e', '\uFEFFa']) {
    const bytes = new TextEncoder().encode(text);
    expect(utf8Length(wellFormed(text))).toBe(bytes.length);
    expect(wellFormed(text)).toBe(Buffer.from(bytes).toString('utf8'));
  }
});
