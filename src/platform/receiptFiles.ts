/**
 * The pictures of receipts on the phone, in a folder of the app's own documents. The name of a file says what is still to be done with
 * it, so that closing the app at any moment leaves nothing in doubt: `waiting` is not on the server yet and may be the only one there
 * is; `cached` is a copy of one that is. Names begin with the budget, so that no other one ever takes them for its own.
 */
import { isPhotoId } from '../domain/receipts';
import { loadFileSystem } from './nativeFiles';

export const PHOTO_NOT_SAVED = "The photo couldn't be saved on this phone. Free some space and try again.";

const FOLDER = 'receipts';
const WAITING = '.waiting.jpg';
const CACHED = '.jpg';
/** Not whole yet. Never listed. */
const PART = '.part';

export type ReceiptFileState = 'waiting' | 'cached';
export type ReceiptFile = { id: string; state: ReceiptFileState; size: number; changedAt: number };

export type ReceiptFiles = {
  /** One entry per photo; `waiting` when there are both. */
  list(): ReceiptFile[];
  /** Resolves when the file is whole on the disk. Does nothing when the photo is there. Throws PHOTO_NOT_SAVED. */
  save(id: string, bytes: Uint8Array, state: ReceiptFileState): Promise<void>;
  read(id: string): Promise<Uint8Array>;
  /** Null when it isn't on the phone. */
  uri(id: string): string | null;
  markUploaded(id: string): void;
  /** One that is on the phone is to be uploaded once more. */
  markWaiting(id: string): void;
  /** Both kinds. Throws when one stays. */
  delete(id: string): void;
  /** Deletes what a crash left half written. */
  tidy(): void;
};

/** Rises when all pictures are deleted. Whoever opened the folder before that writes nothing any more. */
let generation = 0;
const writing = new Map<string, Promise<unknown>>();

type FileSystem = Pick<typeof import('expo-file-system'), 'File' | 'Directory' | 'Paths'>;

function folderOf({ File, Directory, Paths }: FileSystem) {
  const dir = new Directory(Paths.document, FOLDER);
  return {
    file: (name: string) => new File(dir, name),
    make: () => dir.create({ intermediates: true, idempotent: true }),
    entries: () => (dir.exists ? dir.list() : []),
  };
}

/** Call it when the session begins; the function it returns loads the phone's module. */
export function openReceiptFiles(budgetId: string): () => Promise<ReceiptFiles> {
  const mine = generation;
  return async () => {
    const { file, make, entries } = folderOf(await loadFileSystem());
    const nameOf = (id: string, state: ReceiptFileState) => `${budgetId}_${id}${state === 'waiting' ? WAITING : CACHED}`;
    const has = (name: string) => file(name).exists;

    function parse(name: string): { id: string; state: ReceiptFileState } | null {
      if (!name.startsWith(`${budgetId}_`)) return null;
      const rest = name.slice(budgetId.length + 1);
      const id = rest.slice(0, 36);
      const state = rest.slice(36) === WAITING ? 'waiting' : rest.slice(36) === CACHED ? 'cached' : null;
      return state && isPhotoId(id) ? { id, state } : null;
    }
    const stateOf = (id: string) => (['waiting', 'cached'] as const).find((s) => has(nameOf(id, s))) ?? null;

    async function writeWhole(name: string, bytes: Uint8Array): Promise<void> {
      const part = file(name + PART);
      try {
        if (mine !== generation) throw new Error('This session is over.');
        make();
        part.create({ overwrite: true });
        // A copy when it is a view of something larger, of which the phone's module might write everything.
        await part.write(bytes.byteLength === bytes.buffer.byteLength ? bytes : bytes.slice());
        if (part.size !== bytes.length) throw new Error('The file is not whole.');
        if (mine !== generation) throw new Error('This session is over.');
        part.rename(name);
      } catch {
        try {
          file(name + PART).delete();
        } catch {
          /* there is none, or tidy() deletes it */
        }
        throw new Error(PHOTO_NOT_SAVED); // the cause names a path of the phone
      }
    }

    return {
      list() {
        const found = new Map<string, ReceiptFile>();
        for (const entry of entries()) {
          const known = parse(entry.name);
          if (!known || (known.state === 'cached' && found.has(known.id))) continue;
          const { size, modificationTime } = entry.info();
          found.set(known.id, { ...known, size: size ?? 0, changedAt: modificationTime ?? 0 });
        }
        return [...found.values()];
      },
      async save(id, bytes, state) {
        const name = nameOf(id, state);
        const before = writing.get(name);
        if (before) return void (await before);
        if (stateOf(id) !== null) return;
        const run = writeWhole(name, bytes).finally(() => writing.delete(name));
        writing.set(name, run);
        await run;
      },
      async read(id) {
        const state = stateOf(id);
        if (state === null) throw new Error('The photo is not on this phone.');
        return file(nameOf(id, state)).bytes();
      },
      uri(id) {
        const state = stateOf(id);
        return state && file(nameOf(id, state)).uri;
      },
      markUploaded(id) {
        const [waiting, cached] = [nameOf(id, 'waiting'), nameOf(id, 'cached')];
        if (!has(waiting)) return;
        if (has(cached)) file(waiting).delete();
        else file(waiting).rename(cached);
      },
      markWaiting(id) {
        if (stateOf(id) === 'cached') file(nameOf(id, 'cached')).rename(nameOf(id, 'waiting'));
      },
      delete(id) {
        for (const state of ['waiting', 'cached'] as const) if (has(nameOf(id, state))) file(nameOf(id, state)).delete();
      },
      tidy() {
        for (const { name } of entries())
          if (name.endsWith(PART) && !writing.has(name.slice(0, -PART.length)))
            try {
              file(name).delete();
            } catch {
              /* the next time */
            }
      },
    };
  };
}

/** For sign-out: the pictures of every budget. False when one could not be deleted; the others are deleted all the same. */
export async function deleteReceiptFiles(): Promise<boolean> {
  generation++;
  const { entries } = folderOf(await loadFileSystem());
  await Promise.allSettled([...writing.values()]);
  let isClean = true;
  for (const entry of entries())
    try {
      entry.delete();
    } catch {
      isClean = false;
    }
  return isClean;
}
