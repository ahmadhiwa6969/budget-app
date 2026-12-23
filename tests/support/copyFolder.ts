import type { CopyFolder } from '../../src/platform/restoreCopies';

/** A folder in memory. `failAt` makes the step with that number throw, counted from the last `arm`. */
export function memoryFolder(files: Record<string, string> = {}) {
  const all = new Map(Object.entries(files));
  const steps: string[] = [];
  let left = Infinity;
  const step = (what: string) => {
    steps.push(what);
    if (--left === 0) throw new Error(`disk: ${what}`);
  };
  const folder: CopyFolder = {
    list: () => (step('list'), [...all.keys()]),
    async write(name, text) {
      if (all.has(name)) throw new Error('exists');
      all.set(name, text.slice(0, text.length / 2)); // a disk that fills up leaves a part
      step('write');
      all.set(name, text);
    },
    async read(name) {
      step('read');
      return all.get(name)!;
    },
    rename(from, to) {
      step('rename');
      if (all.has(to)) throw new Error('exists');
      all.set(to, all.get(from)!);
      all.delete(from);
    },
    delete(name) {
      step('delete');
      if (!all.delete(name)) throw new Error('missing');
    },
    uri: (name) => `file:///documents/${name}`,
  };
  return { folder, files: all, steps, failAt: (n: number) => void (left = n) };
}
