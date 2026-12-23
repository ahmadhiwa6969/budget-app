/**
 * The copies of the budget that are made before a restore replaces it, and when a session ends with changes that weren't sent
 * (restore spec, Ruling 7), as files in the app's own documents folder. They hold financial data: sign-out deletes them, and no name or error says more than a date.
 */

import { loadFileSystem } from './nativeFiles';

/** The few things done with the folder. Names are plain file names. */
export type CopyFolder = {
  list(): string[];
  /** Refuses a name that exists. Resolves when the file is closed. */
  write(name: string, text: string): Promise<void>;
  read(name: string): Promise<string>;
  /** Refuses a new name that exists. */
  rename(from: string, to: string): void;
  delete(name: string): void;
  uri(name: string): string;
};

export const COPIES_KEPT = 3;

/** `date` and `time` (HH:MM) as on the phone when the copy was made. */
export type RestoreCopy = { name: string; date: string; time: string };

/** What a copy was made before; its name begins with it. `sign-out`: the session ended on its own. */
export type CopyReason = 'restore' | 'sign-out';

const NAME_RE = /^before-(?:restore|sign-out)-(\d{4}-\d{2}-\d{2})-(\d{2})-(\d{2})-(\d{2})(?:-(\d+))?\.json$/;
/** A copy that isn't proven yet. It is never listed, and what a crash leaves is deleted by the next one. */
const UNPROVEN = '.part';
export const isCopyName = (name: string): boolean => NAME_RE.test(name);
export const isSignOutCopy = (name: string): boolean => name.startsWith('before-sign-out-') && isCopyName(name);
const isUnproven = (name: string) => name.endsWith(UNPROVEN) && NAME_RE.test(name.slice(0, -UNPROVEN.length));

const pad2 = (n: number) => String(n).padStart(2, '0');
const baseName = (reason: CopyReason, d: Date) =>
  `before-${reason}-${d.getFullYear()}-${pad2(d.getMonth() + 1)}-${pad2(d.getDate())}-${pad2(d.getHours())}-${pad2(d.getMinutes())}-${pad2(d.getSeconds())}`;

/** The copies, the newest first by the clock of the phone when they were made. */
export function listCopies(folder: CopyFolder): RestoreCopy[] {
  const found = folder.list().flatMap((name) => {
    const m = NAME_RE.exec(name);
    return m ? [{ name, date: m[1], time: `${m[2]}:${m[3]}`, at: `${m[1]} ${m[2]}${m[3]}${m[4]}`, nth: Number(m[5] ?? 1) }] : [];
  });
  found.sort((a, b) => (a.at < b.at ? 1 : a.at > b.at ? -1 : b.nth - a.nth));
  return found.map(({ name, date, time }) => ({ name, date, time }));
}

function tryDelete(folder: CopyFolder, name: string): boolean {
  try {
    folder.delete(name);
    return true;
  } catch {
    return false;
  }
}

/**
 * Writes `text` as a new copy and returns its name. It gets that name, and is listed, only after it was read back from the
 * disk and `prove` accepted what was read. No other copy is touched. Throws when any of this fails.
 */
export async function saveCopy(folder: CopyFolder, text: string, prove: (text: string) => Promise<void>, now: Date, reason: CopyReason = 'restore'): Promise<string> {
  const there = new Set(folder.list());
  for (const name of there) if (isUnproven(name)) tryDelete(folder, name);
  const base = baseName(reason, now);
  // Of the same second: always a higher number than those that are there, so that the newest is known by its name.
  const taken = [...there].filter((n) => n.startsWith(base)).map((n) => Number(/-(\d+)\.json/.exec(n.slice(base.length))?.[1] ?? 1));
  const name = taken.length > 0 ? `${base}-${Math.max(...taken) + 1}.json` : `${base}.json`;
  try {
    await folder.write(name + UNPROVEN, text);
    await prove(await folder.read(name + UNPROVEN));
    folder.rename(name + UNPROVEN, name);
  } catch (e) {
    tryDelete(folder, name + UNPROVEN);
    throw e;
  }
  if (!folder.list().includes(name)) throw new Error('The copy is missing.');
  return name;
}

/**
 * Deletes all but the last few copies. `newest` was just made, so it always stays, also when the clock was ahead for the
 * others. Without it nothing is deleted. `needed` ones go only when no other is left to go.
 */
export function pruneCopies(folder: CopyFolder, newest: string, needed: string[] = []): void {
  const names = listCopies(folder).map((c) => c.name);
  if (!names.includes(newest)) return;
  const others = names.filter((n) => n !== newest);
  const byWorth = [...others.filter((n) => needed.includes(n)), ...others.filter((n) => !needed.includes(n))];
  for (const name of byWorth.slice(COPIES_KEPT - 1)) tryDelete(folder, name);
}

/** For sign-out: unfinished ones too. False when one could not be deleted; the others are deleted all the same. */
export function deleteAllCopies(folder: CopyFolder): boolean {
  return folder
    .list()
    .filter((name) => NAME_RE.test(name) || isUnproven(name))
    .map((name) => tryDelete(folder, name))
    .every(Boolean);
}

/** The part of expo-file-system that is used. `create` and `rename` refuse a name that exists. */
type FileSystem = Pick<typeof import('expo-file-system'), 'File' | 'Paths'>;

export function copyFolder({ File, Paths }: FileSystem): CopyFolder {
  const file = (name: string) => new File(Paths.document, name);
  return {
    list: () => Paths.document.list().map((entry) => entry.name),
    async write(name, text) {
      const f = file(name);
      f.create();
      await f.write(text);
    },
    read: (name) => file(name).text(),
    rename: (from, to) => file(from).rename(to),
    delete: (name) => file(name).delete(),
    uri: (name) => file(name).uri,
  };
}

/** The app's documents folder. The native module loads on demand, so Jest and the web bundle never load it. */
export const documentsFolder = async (): Promise<CopyFolder> => copyFolder(await loadFileSystem());
