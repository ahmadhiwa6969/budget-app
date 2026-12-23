import { phoneFiles } from '../support/phoneFiles';

let mockPhone = phoneFiles();
const mockShare = jest.fn(async (..._: unknown[]) => {});
jest.mock('../../src/platform/nativeFiles', () => ({
  loadFileSystem: async () => mockPhone.fs,
  loadSharing: async () => ({ shareAsync: mockShare }),
}));

import { shareFile } from '../../src/platform/export';
import { copyFolder, listCopies, saveCopy } from '../../src/platform/restoreCopies';
import { deleteSharedFiles, NOT_SAVED } from '../../src/platform/sharedFiles';

const HOUR = 3_600_000;
const NAME = 'budget-2026-12-23.json';
beforeEach(() => {
  mockPhone = phoneFiles();
  mockShare.mockReset().mockImplementation(async () => void mockPhone.log.push('share'));
});

test('the share sheet opens only when the file is written', async () => {
  await shareFile(NAME, '{"a":"بطاقة 🍞"}', 'application/json');
  expect(mockPhone.log).toEqual(['write begins', 'write ends', 'share']);
  expect(mockShare).toHaveBeenCalledWith(`file:///cache/${NAME}`, { mimeType: 'application/json', dialogTitle: NAME });
  expect(mockPhone.disk.get(`/cache/${NAME}`)!.bytes.toString()).toBe('{"a":"بطاقة 🍞"}');
});

test('it waits for a slow write', async () => {
  let end!: () => void;
  mockPhone.state.hold = new Promise((r) => (end = r));
  const sharing = shareFile(NAME, '{}', 'application/json');
  await new Promise((r) => setTimeout(r, 30));
  expect(mockShare).not.toHaveBeenCalled();
  end();
  await sharing;
  expect(mockShare).toHaveBeenCalledTimes(1);
});

test.each([
  ['the write fails', false],
  ['the write says nothing, but the file is too short', true],
])('a full disk: %s. It is said in plain words, nothing is shared, and no part stays', async (_, isSilent) => {
  Object.assign(mockPhone.state, { space: 3, isSilent });
  await expect(shareFile(NAME, '{"a":1}', 'application/json')).rejects.toThrow(new Error(NOT_SAVED));
  expect(mockShare).not.toHaveBeenCalled();
  expect(mockPhone.names()).toEqual([]);
});

test('a CSV with its byte order mark, and half an emoji, have the size that is expected', async () => {
  await shareFile('transactions-2026-12-23.csv', '\uFEFFDate\r\nhalf \ud83c, whole 🍞, wrong way round \udf5e\ud83c', 'text/csv');
  expect(mockShare).toHaveBeenCalledTimes(1);
});

test('the next export deletes those of an hour ago or more, not one that an app may still be reading, and nothing else', async () => {
  const at = (hours: number) => Date.now() - hours * HOUR;
  mockPhone.put('/cache/budget-2026-12-01.json', 'x', at(48));
  mockPhone.put('/cache/before-restore-2026-12-19-08-30-00.json', 'x', at(1.1));
  mockPhone.put('/cache/before-sign-out-2026-12-19-08-30-00-2.json', 'x', at(2));
  mockPhone.put('/cache/search-2026-12-22.csv', 'x', at(0.9));
  mockPhone.put('/cache/font.ttf', 'x', at(48));
  mockPhone.put('/documents/before-restore-2026-12-01-08-30-00.json', 'x', at(48));
  await shareFile('transactions-2026-12-23.csv', 'x', 'text/csv');
  expect(mockPhone.names()).toEqual([
    '/cache/search-2026-12-22.csv',
    '/cache/font.ttf',
    '/documents/before-restore-2026-12-01-08-30-00.json',
    '/cache/transactions-2026-12-23.csv',
  ]);
});

test('an old one that cannot be deleted does not stop the export', async () => {
  mockPhone.put('/cache/budget-2026-12-01.json', 'x', 0);
  mockPhone.state.isDeleteBroken = true;
  await shareFile(NAME, '{}', 'application/json');
  expect(mockShare).toHaveBeenCalledTimes(1);
});

test('signing out deletes all of them, new ones too, and says when it could not', async () => {
  for (const n of [NAME, 'transactions-2026-12-23.csv', 'search-2026-12-23.csv', 'before-restore-2026-12-19-08-30-00.json', 'font.ttf', 'budget-notes.json'])
    mockPhone.put(`/cache/${n}`, 'x');
  mockPhone.state.isDeleteBroken = true;
  expect(await deleteSharedFiles()).toBe(false);
  mockPhone.state.isDeleteBroken = false;
  expect(await deleteSharedFiles()).toBe(true);
  expect(mockPhone.names()).toEqual(['/cache/font.ttf', '/cache/budget-notes.json']);
});

test('the copies: a write that fails later is noticed, and leaves nothing', async () => {
  const folder = copyFolder(mockPhone.fs);
  mockPhone.state.space = 3;
  await expect(saveCopy(folder, '{"a":1}', async () => {}, new Date())).rejects.toThrow();
  expect(mockPhone.names()).toEqual([]);
  mockPhone.state.space = Infinity;
  const name = await saveCopy(folder, '{"a":1}', async (t) => expect(t).toBe('{"a":1}'), new Date());
  expect(listCopies(folder).map((c) => c.name)).toEqual([name]);
});
