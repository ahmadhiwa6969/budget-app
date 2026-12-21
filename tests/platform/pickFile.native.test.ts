import { FILE_TOO_BIG, MAX_IMPORT_BYTES, readPickedCopy } from '../../src/platform/pickFile';

// pickFile itself loads expo-document-picker and expo-file-system with dynamic imports, which Jest
// cannot run; readPickedCopy is the part that touches the picked file.

const cached = (bytes: () => Promise<Uint8Array>, del: () => void = () => {}) => ({
  bytes: jest.fn(bytes),
  arrayBuffer: jest.fn(),
  delete: jest.fn(del),
});

describe('readPickedCopy (device)', () => {
  test('reads with File.bytes(), then deletes the cached copy', async () => {
    // A view into a larger buffer: only the view's own bytes may come back.
    const view = new Uint8Array([9, 65, 66, 67, 9]).subarray(1, 4);
    const file = cached(async () => view);
    const bytes = await readPickedCopy(file, 3);
    expect(Array.from(bytes)).toEqual([65, 66, 67]);
    expect(file.arrayBuffer).not.toHaveBeenCalled();
    expect(file.delete).toHaveBeenCalledTimes(1);
  });

  test('a failing delete does not fail the read', async () => {
    const file = cached(
      async () => new Uint8Array([1]),
      () => {
        throw new Error('gone');
      },
    );
    await expect(readPickedCopy(file, undefined)).resolves.toEqual(new Uint8Array([1]));
  });

  test('a failing read still deletes the cached copy and rethrows', async () => {
    const file = cached(async () => {
      throw new Error('unreadable');
    });
    await expect(readPickedCopy(file, 3)).rejects.toThrow('unreadable');
    expect(file.delete).toHaveBeenCalledTimes(1);
  });

  test('a file over 10 MB is refused before it is read, and its cached copy is deleted', async () => {
    const file = cached(async () => new Uint8Array());
    await expect(readPickedCopy(file, MAX_IMPORT_BYTES + 1)).rejects.toThrow(FILE_TOO_BIG);
    expect(file.bytes).not.toHaveBeenCalled();
    expect(file.delete).toHaveBeenCalledTimes(1);
  });
});
