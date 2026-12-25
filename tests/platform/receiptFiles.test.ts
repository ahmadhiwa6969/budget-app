import { phoneFiles } from '../support/phoneFiles';

let mockPhone = phoneFiles();
jest.mock('../../src/platform/nativeFiles', () => ({ loadFileSystem: async () => mockPhone.fs }));

import { deleteReceiptFiles, openReceiptFiles, PHOTO_NOT_SAVED, type ReceiptFiles } from '../../src/platform/receiptFiles';
import { copyFolder, listCopies } from '../../src/platform/restoreCopies';

const B = '01900000-0000-7000-8000-0000000000b1';
const id = (n: number) => `01900000-0000-7000-8000-${String(n).padStart(12, '0')}`;
const bytes = (n: number, first = 0xff) => new Uint8Array(n).fill(7).map((v, i) => (i === 0 ? first : v));
const names = () => mockPhone.names().map((n) => n.replace('/documents/receipts/', ''));
let files: ReceiptFiles;
beforeEach(async () => {
  mockPhone = phoneFiles();
  files = await openReceiptFiles(B)();
});

test('a photo is in the app’s own folder, waiting, and is read back as it was', async () => {
  expect(files.list()).toEqual([]);
  await files.save(id(1), bytes(10), 'waiting');
  expect(names()).toEqual([`${B}_${id(1)}.waiting.jpg`]);
  expect(files.list()).toMatchObject([{ id: id(1), state: 'waiting', size: 10 }]);
  expect(await files.read(id(1))).toEqual(bytes(10));
  expect(files.uri(id(1))).toBe(`file:///documents/receipts/${B}_${id(1)}.waiting.jpg`);
  expect(files.uri(id(2))).toBeNull();
});

test('uploaded: the same file under another name; twice does no harm', async () => {
  await files.save(id(1), bytes(10), 'waiting');
  files.markUploaded(id(1));
  files.markUploaded(id(1));
  expect(files.list()).toMatchObject([{ id: id(1), state: 'cached', size: 10 }]);
  // Cut off, or two at once: a file of both kinds. It counts as waiting until it is marked.
  mockPhone.put(`/documents/receipts/${B}_${id(1)}.waiting.jpg`, 'x');
  expect(files.list()).toMatchObject([{ id: id(1), state: 'waiting' }]);
  files.markUploaded(id(1));
  expect(files.list()).toMatchObject([{ id: id(1), state: 'cached', size: 10 }]);
});

test('back to waiting: the same file, to be sent once more', async () => {
  await files.save(id(1), bytes(10), 'cached');
  files.markWaiting(id(1));
  files.markWaiting(id(1));
  files.markWaiting(id(2)); // not on the phone
  expect(files.list()).toMatchObject([{ id: id(1), state: 'waiting', size: 10 }]);
});

test('saving waits for the disk, and a photo that is there already is not written again', async () => {
  let end!: () => void;
  mockPhone.state.hold = new Promise((r) => (end = r));
  let isDone = false;
  const saving = files.save(id(1), bytes(10), 'waiting').then(() => (isDone = true));
  await new Promise((r) => setTimeout(r, 20));
  expect([isDone, files.list()]).toEqual([false, []]); // never listed half
  end();
  await saving;
  files.markUploaded(id(1));
  await files.save(id(1), bytes(10), 'waiting');
  expect(files.list()).toMatchObject([{ state: 'cached' }]);
});

test.each([
  ['an error', false],
  ['nothing said', true],
])('a full disk with %s: plain words, and no part stays', async (_, isSilent) => {
  Object.assign(mockPhone.state, { space: 3, isSilent });
  await expect(files.save(id(1), bytes(10), 'waiting')).rejects.toThrow(new Error(PHOTO_NOT_SAVED));
  expect(names()).toEqual([]);
});

test('what a crash left half written is cleaned up, not what is being written', async () => {
  mockPhone.put(`/documents/receipts/${B}_${id(1)}.waiting.jpg.part`, 'x');
  let end!: () => void;
  mockPhone.state.hold = new Promise((r) => (end = r));
  const saving = files.save(id(2), bytes(10), 'waiting');
  files.tidy();
  expect(names()).toEqual([`${B}_${id(2)}.waiting.jpg.part`]);
  end();
  await saving;
  expect(files.list()).toHaveLength(1);
});

test('files of another budget are never taken for this one’s', async () => {
  await files.save(id(1), bytes(10), 'waiting');
  const other = await openReceiptFiles(B.replace('b1', 'b2'))();
  expect(other.list()).toEqual([]);
  expect(other.uri(id(1))).toBeNull();
});

test('deleting them all takes everything in the folder and nothing else', async () => {
  mockPhone.put('/documents/before-restore-2026-12-19-08-30-00.json', 'x');
  await files.save(id(1), bytes(10), 'waiting');
  mockPhone.put('/documents/receipts/x.part', 'x');
  expect(listCopies(copyFolder(mockPhone.fs))).toHaveLength(1);
  expect(await deleteReceiptFiles()).toBe(true);
  expect(names()).toEqual(['/documents/before-restore-2026-12-19-08-30-00.json']);
});

test('one that cannot be deleted is told', async () => {
  await files.save(id(1), bytes(10), 'waiting');
  mockPhone.state.isDeleteBroken = true;
  expect(await deleteReceiptFiles()).toBe(false);
});

test('there never was a folder: nothing to delete', async () => {
  expect(await deleteReceiptFiles()).toBe(true);
});

test('a photo that is being saved when all are deleted does not come back, and later ones are refused until opened again', async () => {
  let end!: () => void;
  mockPhone.state.hold = new Promise((r) => (end = r));
  const saving = files.save(id(1), bytes(10), 'cached').catch((e: Error) => e.message);
  const deleting = deleteReceiptFiles();
  await new Promise((r) => setTimeout(r, 10));
  end();
  expect(await saving).toBe(PHOTO_NOT_SAVED);
  expect(await deleting).toBe(true);
  expect(names()).toEqual([]);
  mockPhone.state.hold = null;
  await expect(files.save(id(1), bytes(10), 'cached')).rejects.toThrow(PHOTO_NOT_SAVED);
  expect(names()).toEqual([]);
  await (await openReceiptFiles(B)()).save(id(1), bytes(10), 'cached');
  expect(names()).toHaveLength(1);
});

test('the session is known from when it was asked for, not from when the module had loaded', async () => {
  const open = openReceiptFiles(B);
  await deleteReceiptFiles();
  await expect((await open()).save(id(1), bytes(10), 'cached')).rejects.toThrow(PHOTO_NOT_SAVED);
});
