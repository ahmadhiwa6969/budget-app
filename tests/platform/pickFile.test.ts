import { FILE_TOO_BIG, MAX_IMPORT_BYTES, pickFile } from '../../src/platform/pickFile.web';

// The device picker (src/platform/pickFile.ts) loads expo-document-picker with a dynamic import,
// which Jest cannot run; its screen-level behaviour is covered with a mocked pickFile.

type Listener = () => void;
function fakeInput(onClick: (input: FakeInput) => void) {
  const input: FakeInput = {
    type: '',
    accept: '',
    style: {},
    files: null,
    listeners: {},
    addEventListener(type: string, cb: Listener) {
      input.listeners[type] = cb;
    },
    remove: jest.fn(),
    click: () => onClick(input),
  };
  (global as any).document = { createElement: jest.fn(() => input), body: { appendChild: jest.fn() } };
  return input;
}
type FakeInput = {
  type: string;
  accept: string;
  style: Record<string, string>;
  files: { name: string; size: number; arrayBuffer(): Promise<ArrayBuffer> }[] | null;
  listeners: Record<string, Listener>;
  addEventListener(type: string, cb: Listener): void;
  remove: jest.Mock;
  click(): void;
};
const csvFile = (bytes: number[], size = bytes.length) => ({
  name: 'ml.csv',
  size,
  arrayBuffer: jest.fn(async () => new Uint8Array(bytes).buffer),
});

afterEach(() => {
  delete (global as any).document;
});

describe('pickFile (web)', () => {
  test('a hidden CSV file input; the chosen file is read as bytes and the input removed', async () => {
    const file = csvFile([65, 66, 67]);
    const input = fakeInput((i) => {
      i.files = [file];
      i.listeners.change();
    });
    const picked = await pickFile();
    expect(input.type).toBe('file');
    expect(input.accept).toBe('.csv,text/csv');
    expect(input.style.display).toBe('none');
    expect(picked?.name).toBe('ml.csv');
    expect(Array.from(picked!.bytes)).toEqual([65, 66, 67]);
    expect(input.remove).toHaveBeenCalled();
  });

  test('a cancelled pick is null', async () => {
    const input = fakeInput((i) => i.listeners.cancel());
    await expect(pickFile()).resolves.toBeNull();
    expect(input.remove).toHaveBeenCalled();
  });

  test('a file over 10 MB is refused before it is read', async () => {
    expect(MAX_IMPORT_BYTES).toBe(10 * 1024 * 1024);
    const file = csvFile([], MAX_IMPORT_BYTES + 1);
    fakeInput((i) => {
      i.files = [file];
      i.listeners.change();
    });
    await expect(pickFile()).rejects.toThrow(FILE_TOO_BIG);
    expect(FILE_TOO_BIG).toBe('This file is too big to import (over 10 MB).');
    expect(file.arrayBuffer).not.toHaveBeenCalled();
  });
});
