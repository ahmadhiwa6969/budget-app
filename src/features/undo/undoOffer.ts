import { UndoRefused } from '../../data/deletion';
import type { Transaction } from '../../domain/types';
import { timeToAct } from '../../platform/timeToAct';

// The one deletion that can be undone right now. It lives only in memory, and outlasts the screen that deleted.

export const UNDO_MS = 8_000;

/** offered: for a while. failed: until it is tried again or closed. refused: it can't be undone, and `message` says why. */
export type UndoState = { state: 'offered' | 'undoing' | 'failed' | 'refused'; message: string | null };
type Offer = { ids: string[]; undo: () => Promise<void>; shown: UndoState; timer?: ReturnType<typeof setTimeout> };

let offer: Offer | null = null;
/** The deletions that are still being written. */
const deleting = new Set<string[]>();
const watchers = new Set<() => void>();

const tell = () => [...watchers].forEach((cb) => cb());
function set(next: Offer | null): void {
  if (offer !== next) clearTimeout(offer?.timer);
  offer = next;
  tell();
}
function show(o: Offer, shown: UndoState): void {
  clearTimeout(o.timer);
  o.shown = shown;
  tell();
}

export const currentUndo = (): UndoState | null => offer?.shown ?? null;
export function watchUndo(cb: () => void): () => void {
  watchers.add(cb);
  return () => void watchers.delete(cb);
}

/** The rows that deleting this one takes away. */
export const legsOf = (t: Pick<Transaction, 'id' | 'transferPeerId'>): string[] => (t.transferPeerId ? [t.id, t.transferPeerId] : [t.id]);

/** Whether the deletion of this row is being written, or can still be undone: what belongs to it must not be erased yet. */
export const isUndoable = (id: string): boolean => !!offer?.ids.includes(id) || [...deleting].some((ids) => ids.includes(id));

/** Closes the offer. When the budget goes too (sign-out, restore), no deletion that is still being written gets one. */
export function endUndo(): void {
  deleting.clear();
  if (offer) set(null);
}
export const closeUndo = (): void => {
  if (offer) set(null);
};

function hideAfter(o: Offer, ms: number): void {
  clearTimeout(o.timer);
  o.timer = setTimeout(() => offer === o && set(null), ms);
}

/**
 * Runs `remove`, which deletes the rows `ids` and returns how to undo that (null when it deleted nothing), and then offers the undo.
 * Throws what `remove` throws.
 */
export async function deleteWithUndo(ids: string[], remove: () => Promise<(() => Promise<void>) | null>): Promise<void> {
  deleting.add(ids);
  let undo: (() => Promise<void>) | null;
  try {
    undo = await remove();
  } catch (e) {
    deleting.delete(ids);
    throw e;
  }
  if (!deleting.delete(ids) || !undo) return; // ended meanwhile, or nothing to undo
  const mine: Offer = { ids, undo, shown: { state: 'offered', message: null } };
  const from = Date.now();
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
    await mine.undo();
  } catch (e) {
    if (offer === mine) show(mine, { state: e instanceof UndoRefused ? 'refused' : 'failed', message: e instanceof Error ? e.message : String(e) });
    return false;
  }
  if (offer === mine) set(null);
  return true;
}
