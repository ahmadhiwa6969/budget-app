import { BACKUP_DAMAGED, BACKUP_TOO_BIG, MAX_BACKUP_BYTES, NOT_A_BACKUP, readBackup } from '../../src/domain/backup';
import { readBackupFile } from '../../src/platform/pickBackup';
import { exportJson } from '../../src/platform/export';
import { fullBudget } from '../support/fullBudget';

// pickBackup itself loads expo-document-picker and expo-file-system with dynamic imports, which Jest cannot run.
const cached = (content: Uint8Array | string, size?: number) => {
  const bytes = typeof content === 'string' ? new TextEncoder().encode(content) : content;
  return { size: size ?? bytes.length, bytes: jest.fn(async () => bytes), delete: jest.fn() };
};
let text: string;
beforeAll(async () => void (text = await exportJson((await fullBudget()).repo)));

test('gives the text of the file and deletes the copy that the picker made', async () => {
  const file = cached(text);
  expect(await readBackupFile(file, file.size)).toBe(text);
  expect(file.delete).toHaveBeenCalledTimes(1);
});

test.each([
  ['the picker says so', MAX_BACKUP_BYTES + 1, 5],
  ['only the copy shows it', undefined, MAX_BACKUP_BYTES + 1],
  ['the picker says less than the copy has', 5, MAX_BACKUP_BYTES + 1],
])('a file over 50 MB is refused before it is read: %s', async (_, said, real) => {
  const file = cached('', real);
  await expect(readBackupFile(file, said)).rejects.toThrow(BACKUP_TOO_BIG);
  expect(file.bytes).not.toHaveBeenCalled();
  expect(file.delete).toHaveBeenCalledTimes(1);
});

test('one of exactly 50 MB is read', async () => {
  const file = cached('{}', MAX_BACKUP_BYTES);
  expect(await readBackupFile(file, MAX_BACKUP_BYTES)).toBe('{}');
});

test('one wrong byte anywhere, also after the end, and the file is damaged', async () => {
  const good = new TextEncoder().encode(text);
  const inName = text.indexOf('بطاقة');
  const at = new TextEncoder().encode(text.slice(0, inName)).length;
  const hurt = good.slice();
  hurt[at] = 0x41;
  for (const bytes of [hurt, Uint8Array.from([...good, 0xff])])
    await expect(readBackupFile(cached(bytes), undefined).then((t) => readBackup(t))).rejects.toThrow(BACKUP_DAMAGED);
});

test('a photo, or text in another encoding, is not a backup', async () => {
  const utf16 = new Uint8Array(Buffer.from(`\uFEFF${text.slice(0, 500)}`, 'utf16le'));
  for (const bytes of [Uint8Array.from([0xff, 0xd8, 0xff, 0xe0, 0, 16]), utf16])
    await expect(readBackupFile(cached(bytes), undefined).then((t) => readBackup(t))).rejects.toThrow(NOT_A_BACKUP);
});

test('a copy that cannot be read or deleted: the first is an error, the second is not', async () => {
  const unread = cached('');
  unread.bytes.mockRejectedValue(new Error('disk'));
  await expect(readBackupFile(unread, 3)).rejects.toThrow('disk');
  expect(unread.delete).toHaveBeenCalledTimes(1);
  const stays = cached('{}');
  stays.delete.mockImplementation(() => {
    throw new Error('gone');
  });
  expect(await readBackupFile(stays, 2)).toBe('{}');
});
