import { copyFolder, type CopyFolder, deleteAllCopies, listCopies, pruneCopies, saveCopy } from '../../src/platform/restoreCopies';
import { memoryFolder } from '../support/copyFolder';

const NOW = new Date(2026, 11, 23, 9, 5, 7);
const NAME = 'before-restore-2026-12-23-09-05-07.json';
const older = (day: number) => `before-restore-2026-12-0${day}-10-00-00.json`;
const good = async () => {};

test('a copy is written, read back, proven, and only then listed', async () => {
  const f = memoryFolder({ 'other.json': 'x' });
  const prove = jest.fn(async (text: string) => {
    expect(text).toBe('{"a":1}');
    expect(listCopies(f.folder)).toEqual([]);
  });
  expect(await saveCopy(f.folder, '{"a":1}', prove, NOW)).toBe(NAME);
  expect(prove).toHaveBeenCalledTimes(1);
  expect(listCopies(f.folder)).toEqual([{ name: NAME, date: '2026-12-23', time: '09:05' }]);
  expect(Object.fromEntries(f.files)).toEqual({ 'other.json': 'x', [NAME]: '{"a":1}' });
});

test('a copy that is not proven is not kept', async () => {
  const f = memoryFolder({ [older(1)]: 'old' });
  await expect(saveCopy(f.folder, 'text', async () => Promise.reject(new Error('no')), NOW)).rejects.toThrow('no');
  expect([...f.files]).toEqual([[older(1), 'old']]);
});

test('an existing file is never written over, also with the clock set back', async () => {
  const f = memoryFolder({ [NAME]: 'first' });
  const second = await saveCopy(f.folder, 'second', good, NOW);
  const third = await saveCopy(f.folder, 'third', good, NOW);
  expect(f.files.get(NAME)).toBe('first');
  expect([f.files.get(second), f.files.get(third)]).toEqual(['second', 'third']);
  expect(listCopies(f.folder).map((c) => c.name)).toEqual([third, second, NAME]);
});

test('in the same second a new one always gets a higher number, also when a lower one is free', async () => {
  const f = memoryFolder({ [NAME.replace('.json', '-2.json')]: 'x' });
  expect(await saveCopy(f.folder, 'y', good, NOW)).toBe(NAME.replace('.json', '-3.json'));
  expect(await saveCopy(f.folder, 'y', good, NOW, 'sign-out')).toBe(NAME.replace('restore', 'sign-out'));
});

test('a needed copy goes only when no other is left to go', () => {
  const f = memoryFolder(Object.fromEntries([1, 2, 3, 4].map((d) => [older(d), 'x'])));
  pruneCopies(f.folder, older(4), [older(1)]);
  expect([...f.files.keys()]).toEqual([older(1), older(3), older(4)]);
});

test('a failure at any step leaves the copies that were there, and the new one complete or not listed', async () => {
  let sawSuccess = false;
  for (let n = 1; !sawSuccess; n++) {
    const before = { [older(1)]: '1', [older(2)]: '2', [older(3)]: '3', 'before-restore-2026-12-01-09-00-00.json.part': 'half' };
    const f = memoryFolder(before);
    f.failAt(n);
    const name = await saveCopy(f.folder, 'new', good, NOW).catch(() => null);
    f.failAt(Infinity);
    for (const day of [1, 2, 3]) expect(f.files.get(older(day))).toBe(String(day));
    const added = listCopies(f.folder).filter((c) => !(c.name in before));
    for (const c of added) expect(f.files.get(c.name)).toBe('new');
    if (name !== null) expect(added.map((c) => c.name)).toEqual([name]);
    sawSuccess = n > f.steps.length; // no step was left to fail
    expect(n).toBeLessThan(30);
  }
});

test('the newest three stay, and always the one just made', async () => {
  const files = Object.fromEntries([1, 2, 3, 4].map((d) => [older(d), String(d)]));
  const f = memoryFolder({ ...files, 'other.json': 'x' });
  pruneCopies(f.folder, older(4));
  expect([...f.files.keys()].sort()).toEqual([older(2), older(3), older(4), 'other.json']);
  // The clock was ahead when the others were made.
  const g = memoryFolder(files);
  pruneCopies(g.folder, older(1));
  expect([...g.files.keys()].sort()).toEqual([older(1), older(3), older(4)]);
  // Nothing is deleted when the new one is not there.
  const h = memoryFolder(files);
  pruneCopies(h.folder, NAME);
  expect(h.files.size).toBe(4);
});

test('signing out deletes all of them, also unfinished ones, and nothing else', () => {
  const f = memoryFolder({ [older(1)]: '1', [`${NAME}.part`]: 'x', 'other.json': 'x', 'before-restore-notes.txt': 'x' });
  expect(deleteAllCopies(f.folder)).toBe(true);
  expect([...f.files.keys()]).toEqual(['other.json', 'before-restore-notes.txt']);
  const g = memoryFolder({ [older(1)]: '1', [older(2)]: '2' });
  g.failAt(2);
  expect(deleteAllCopies(g.folder)).toBe(false);
  expect(g.files.size).toBe(1); // the other one is deleted all the same
});

test('uses the files of the phone: waits for the write, and never overwrites', async () => {
  const disk = new Map<string, string>();
  class File {
    path: string;
    constructor(dir: { path: string }, public name: string) {
      this.path = `${dir.path}/${name}`;
    }
    get uri() {
      return `file://${this.path}`;
    }
    create(opts?: { overwrite?: boolean }) {
      if (disk.has(this.path) && !opts?.overwrite) throw new Error('exists');
      disk.set(this.path, '');
    }
    async write(text: string) {
      await new Promise((r) => setTimeout(r, 5));
      disk.set(this.path, text);
    }
    text = async () => disk.get(this.path)!;
    rename(name: string) {
      const to = this.path.replace(/[^/]+$/, name);
      if (disk.has(to)) throw new Error('exists');
      disk.set(to, disk.get(this.path)!);
      disk.delete(this.path);
    }
    delete = () => void disk.delete(this.path);
  }
  const document = { path: '/documents', list: () => [...disk.keys()].map((p) => new File(document, p.split('/').pop()!)) };
  const folder: CopyFolder = copyFolder({ File, Paths: { document } } as never);
  await folder.write('a', 'one');
  expect(disk.get('/documents/a')).toBe('one');
  await expect(folder.write('a', 'two')).rejects.toThrow('exists');
  const name = await saveCopy(folder, 'text', good, NOW);
  expect(await folder.read(name)).toBe('text');
  expect(folder.uri(name)).toBe(`file:///documents/${NAME}`);
  folder.delete('a');
  expect([...disk.keys()]).toEqual([`/documents/${NAME}`]);
});
