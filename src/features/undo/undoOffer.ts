import { UndoRefused } from '../../data/deletion';
import type { Transaction } from '../../domain/types';
import { timeToAct } from '../../platform/timeToAct';

// The last deletion, which can be undone right now. It lives only in memory, and outlasts the screen that deleted.

export const UNDO_MS = 8_000;

/** offered: for a while. failed: until it is tried again or closed. refused: it can't be undone, and `message` says why.
 * `isEarlier`: another deletion came after this one, and was shown first. */
export type UndoState = { state: 'offered' | 'undoing' | 'failed' | 'refused'; message: string | null; isEarlier?: true };
type Offer = { ids: string[]; undo: () => Promise<void>; shown: UndoState; timer?: ReturnType<typeof setTimeout> };

let offer: Offer | null = null;
/** Those whose undo was running or had failed when the next deletion came. They show again after it, unless the undo works. */
let earlier: Offer[] = [];
/** The deletions that are still being written. */
const deleting = new Set<string[]>();
/** Deletions and undos that are being written. */
const running = new Set<Promise<unknown>>();
let holds = 0;
const watchers = new Set<() => void>();

const tell = () => [...watchers].forEach((cb) => cb());
function set(next: Offer | null): void {
  if (offer !== next) clearTimeout(offer?.timer);
  offer = next;
  tell();
}
const close = () => set(earlier.shift() ?? null);
function show(o: Offer, shown: UndoState): void {
  clearTimeout(o.timer);
  o.shown = o.shown.isEarlier ? { ...shown, isEarlier: true } : shown;
  tell();
}
function track<T>(work: Promise<T>): Promise<T> {
  const ended = work.then(() => undefined, () => undefined).then(() => void running.delete(ended));
  running.add(ended);
  return work;
}

export const currentUndo = (): UndoState | null => offer?.shown ?? null;
export function watchUndo(cb: () => void): () => void {
  watchers.add(cb);
  return () => void watchers.delete(cb);
}

/** The rows that deleting this one takes away. */
export const legsOf = (t: Pick<Transaction, 'id' | 'transferPeerId'>): string[] => (t.transferPeerId ? [t.id, t.transferPeerId] : [t.id]);

/** Whether the deletion of this row is being written, or can still be undone: what belongs to it must not be erased yet. */
export const isUndoable = (id: string): boolean => [...deleting, ...earlier.map((o) => o.ids), offer?.ids ?? []].some((ids) => ids.includes(id));

/** Closes the offer. When the budget goes too (sign-out, restore), no deletion that is still being written gets one. */
export function endUndo(): void {
  deleting.clear();
  earlier = [];
  if (offer) set(null);
}
export const closeUndo = (): void => {
  if (offer) close();
};

/**
 * For a budget that is about to go: ends the offer, and no deletion opens another one until `release`. `settled` when the deletions and
 * undos that were running have ended, however they did; it never rejects.
 */
export function holdUndo(): { settled: Promise<void>; release: () => void } {
  endUndo();
  holds++;
  let isHeld = true;
  return {
    settled: Promise.all(running).then(() => undefined),
    release: () => {
      if (isHeld) holds--;
      isHeld = false;
    },
  };
}

function hideAfter(o: Offer, ms: number): void {
  clearTimeout(o.timer);
  o.timer = setTimeout(() => offer === o && close(), ms);
}

/**
 * Runs `remove`, which deletes the rows `ids` and returns how to undo that (null when it deleted nothing), and then offers the undo.
 * Throws what `remove` throws.
 */
export async function deleteWithUndo(ids: string[], remove: () => Promise<(() => Promise<void>) | null>): Promise<void> {
  if (holds > 0) return void (await track(remove()));
  deleting.add(ids);
  let undo: (() => Promise<void>) | null;
  try {
    undo = await track(remove());
  } catch (e) {
    deleting.delete(ids);
    throw e;
  }
  if (!deleting.delete(ids) || !undo) return; // ended meanwhile, or nothing to undo
  const mine: Offer = { ids, undo, shown: { state: 'offered', message: null } };
  const from = Date.now();
  if (offer && (offer.shown.state === 'undoing' || offer.shown.state === 'failed')) {
    offer.shown = { ...offer.shown, isEarlier: true };
    earlier.push(offer);
  }
  set(mine);
  hideAfter(mine, UNDO_MS);
  void timeToAct(UNDO_MS).then(
    (ms) => {
      if (offer === mine && mine.shown.state === 'offered') hideAfter(mine, from + ms - Date.now());
    },
    () => undefined,
  );
}

/** Undoes the deletion. True when it is undone; otherwise the offer says why not. A second call while one runs does nothing. */
export async function takeUndo(): Promise<boolean> {
  const mine = offer;
  if (!mine || (mine.shown.state !== 'offered' && mine.shown.state !== 'failed')) return false;
  show(mine, { state: 'undoing', message: null });
  try {
    await track(mine.undo());
  } catch (e) {
    if (offer === mine || earlier.includes(mine)) show(mine, { state: e instanceof UndoRefused ? 'refused' : 'failed', message: e instanceof Error ? e.message : String(e) });
    return false;
  }
  earlier = earlier.filter((o) => o !== mine);
  if (offer === mine) close();
  return true;
}
