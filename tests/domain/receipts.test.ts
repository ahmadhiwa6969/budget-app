import { isJpeg, parseReceipts, RECEIPT_PREFIX, receiptPath, receiptValue, removedReceipts } from '../../src/domain/receipts';
import type { BudgetSetting } from '../../src/domain/types';

const id = (n: number) => `01900000-0000-7000-8000-${String(n).padStart(12, '0')}`;
const AT = '2026-12-23T10:00:00.000Z';
const good = { transactionId: id(9), size: 300_000, width: 1200, height: 1600, addedAt: AT };
const row = (n: number, value: unknown, more: Partial<BudgetSetting> = {}): BudgetSetting => ({
  id: `row${n}`, budgetId: 'b', updatedAt: AT, deleted: false, key: RECEIPT_PREFIX + id(n), value: typeof value === 'string' ? value : JSON.stringify(value), ...more,
});

test('a photo is read back as it was written', () => {
  expect(parseReceipts([row(1, receiptValue(good))])).toEqual([{ id: id(1), ...good }]);
});

test('in the order they were added; the id settles the rest', () => {
  const rows = [row(3, receiptValue(good)), row(2, receiptValue({ ...good, addedAt: '2026-12-24T10:00:00.000Z' })), row(1, receiptValue(good))];
  expect(parseReceipts(rows).map((r) => r.id)).toEqual([id(1), id(3), id(2)]);
});

test.each<[string, BudgetSetting]>([
  ['a deleted row', row(1, receiptValue(good), { deleted: true })],
  ['a removed one whose row is still to be deleted', row(1, receiptValue(good, AT))],
  ['another setting', row(1, receiptValue(good), { key: `favourite:${id(1)}` })],
  // The id names a file and a path, so it can't be just anything.
  ['an id that leads elsewhere', row(1, receiptValue(good), { key: `${RECEIPT_PREFIX}../../budget` })],
  ['an id with more after it', row(1, receiptValue(good), { key: `${RECEIPT_PREFIX}${id(1)}\n` })],
  ['no JSON', row(1, '{')],
  ['null', row(1, 'null')],
  ['a later version', row(1, { v: 2, ...good })],
  ['no payment', row(1, { v: 1, ...good, transactionId: null })],
  ['a size of nothing', row(1, { v: 1, ...good, size: 0 })],
  ['half a pixel', row(1, { v: 1, ...good, width: 1.5 })],
  ['a height in words', row(1, { v: 1, ...good, height: '9' })],
  ['no time', row(1, { v: 1, ...good, addedAt: 'yesterday' })],
])('skips %s', (_, r) => {
  expect(parseReceipts([r])).toEqual([]);
});

test('removed photos are only those that the owner removed and whose row is deleted', () => {
  expect(
    removedReceipts([
      row(1, receiptValue(good, AT), { deleted: true }),
      row(2, receiptValue(good), { deleted: true }), // by a restore, which deletes rows without saying so in them
      row(3, receiptValue(good, AT)),
      row(4, { v: 2, ...good, removedAt: AT }, { deleted: true }),
      row(5, { v: 1, ...good, removedAt: 'x' }, { deleted: true }),
    ]),
  ).toEqual([{ id: id(1), removedAt: AT }]);
});

test('the path on the server', () => {
  expect(receiptPath(id(7), id(1))).toBe(`${id(7)}/${id(1)}.jpg`);
});

test('a JPEG is known by how it begins', () => {
  expect(isJpeg(new Uint8Array([0xff, 0xd8, 0xff, 0xe0]))).toBe(true);
  expect(isJpeg(new Uint8Array([0x89, 0x50, 0x4e, 0x47]))).toBe(false);
  expect(isJpeg(new Uint8Array([0xff, 0xd8]))).toBe(false);
});
