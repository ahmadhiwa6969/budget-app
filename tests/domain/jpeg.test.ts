import { cleanJpeg } from '../../src/domain/jpeg';

const text = (s: string) => [...s].map((c) => c.charCodeAt(0));
const segment = (marker: number, body: number[]) => [0xff, marker, (body.length + 2) >> 8, (body.length + 2) & 255, ...body];
const START = [0xff, 0xd8];
const END = [0xff, 0xd9];
const JFIF = segment(0xe0, [...text('JFIF\0'), 1, 1, 0, 0, 1, 0, 1, 0, 0]);
const EXIF = segment(0xe1, [...text('Exif\0\0'), ...text('GPS 36.19N 44.01E')]);
const XMP = segment(0xe1, text('http://ns.adobe.com/xap/1.0/\0<x>place</x>'));
const ICC = segment(0xe2, [...text('ICC_PROFILE\0'), 1, 1, 9]);
const MPF = segment(0xe2, text('MPF\0rest'));
const IPTC = segment(0xed, text('Photoshop 3.0\0city'));
const ADOBE = segment(0xee, text('Adobe'));
const COMMENT = segment(0xfe, text('taken by'));
const TABLE = segment(0xdb, [0, 1, 0xff, 0xd9, 2]); // looks like an end, but is within a segment
const FRAME = segment(0xc0, [8, 0, 1, 0, 1, 1]);
// Entropy-coded data holds stuffed bytes and restart marks.
const SCAN = [...segment(0xda, [1, 1, 0, 0]), 5, 0xff, 0x00, 6, 0xff, 0xd0, 7, 0xff, 0xff, 0x00];
const file = (...parts: number[][]) => new Uint8Array(parts.flat());

test('place, camera, comments and other details go; what the picture needs stays', () => {
  const clean = cleanJpeg(file(START, JFIF, EXIF, XMP, ICC, MPF, IPTC, ADOBE, COMMENT, TABLE, FRAME, SCAN, END));
  expect(clean).toEqual(file(START, JFIF, ICC, ADOBE, TABLE, FRAME, SCAN, END));
});

test('details between and after the scans go too: a picture behind the picture has its own', () => {
  const clean = cleanJpeg(file(START, TABLE, FRAME, SCAN, EXIF, TABLE, SCAN, END, START, EXIF, SCAN, END));
  expect(clean).toEqual(file(START, TABLE, FRAME, SCAN, TABLE, SCAN, END));
});

test('one without details stays as it is', () => {
  const plain = file(START, JFIF, TABLE, FRAME, SCAN, END);
  expect(cleanJpeg(plain)).toEqual(plain);
});

test.each([
  ['nothing', file()],
  ['another type', new Uint8Array(text('\x89PNG....'))],
  ['one that is cut off in a segment', file(START, JFIF, EXIF.slice(0, 9))],
  ['one that is cut off in the picture', file(START, JFIF, TABLE, FRAME, SCAN)],
  ['one cut off right before its end', file(START, JFIF, TABLE, FRAME, SCAN, [0xff])],
  ['bytes that are no segment', file(START, JFIF, [1, 2, 3, 4], END)],
  ['one without a picture', file(START, JFIF, END)],
])('null for %s', (_, bytes) => {
  expect(cleanJpeg(bytes)).toBeNull();
});
