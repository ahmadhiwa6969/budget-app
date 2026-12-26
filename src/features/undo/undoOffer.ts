import { UndoRefused } from '../../data/deletion';
import { Unanswered } from '../../data/repository';
import { onceOnly } from '../../data/unanswered';
import type { Transaction } from '../../domain/types';
import { timeToAct } from '../../platform/timeToAct';

// The last deletion, change of many payments or action on the Plan, which can be undone right now. It lives only in memory, and outlasts the
// screen that did it.

export const UNDO_MS = 8_000;

/** offered: for a while. failed: until it is tried again or closed. refused: it can't be undone, and `message` says why.
 * `isEarlier`: another deletion came after this one, and was shown first. */
export type UndoState = { state: 'offered' | 'undoing' | 'failed' | 'refused'; message: string | null; isEarlier?: true; words?: UndoWords };
/** What the bar says, when it isn't about one deleted payment. */
export type UndoWords = { done: string; back: string; failed: string };
/** A text says that not all of it could be undone, and why; it can't be tried again. */
type Undo = () => Promise<void | string>;
/** Without words it is about one deleted payment. */
export type Undoable = { undo: Undo; words?: UndoWords };
type Offer = { ids: string[]; undo: Undo; shown: UndoState; timer?: ReturnType<typeof setTimeout> };

let offer: Offer | null = null;
/** Those whose undo was running or had failed when the next deletion came. They show again after it, unless the undo works. */
let earlier: Offer[] = [];
/** The deletions that are still being written. */
const deleting = new Set<string[]>();
/** Deletions and undos that are being written. */
const running = new Set<Promise<unknown>>();
let holds = 0;
/** Counts the budgets that went. */
let era = 0;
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
  const { isEarlier, words } = o.shown;
  o.shown = { ...shown, ...(isEarlier && { isEarlier }), ...(words && { words }) };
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
  era++;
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

/** Thrown for an action that wrote nothing. `about` says which it was, for the owner who can't see that any more. */
export class NotDone extends Error {
  constructor(message: string, readonly about: string) {
    super(message);
  }
}
/** Tells that an action failed whose sheet was closed meanwhile; after what the bar says now. */
export function sayNotDone({ message, about }: NotDone): void {
  const mine: Offer = { ids: [], undo: async () => undefined, shown: { state: 'refused', message: `Not done: ${about}. ${message}` } };
  if (offer) earlier.push(mine);
  else set(mine);
}

/**
 * Runs an action for withUndo. `offer` says how to undo what it did, or null for nothing to undo. `isUnsure`, on the web: nobody answered,
 * so it may be done. The undo finds that out first; and it can be called again after an error, without undoing anything twice: so its `undo`
 * is one call of a service, and `text` makes the text of what that returns.
 */
export async function undoable<D, U>(
  act: () => Promise<D>,
  offer: (done: D, isUnsure: boolean) => { undo: () => Promise<U>; text?: (undone: U) => string | undefined; words?: UndoWords } | null,
): Promise<Undoable | null> {
  let open: Unanswered | null = null;
  const done = await act().catch((e) => {
    if (!(e instanceof Unanswered)) throw e;
    open = e;
    return e.result as D;
  });
  const o = offer(done, open !== null);
  if (!o) return null;
  const undo = onceOnly(o.undo);
  const settle = async () => {
    const state = open ? await open.settle() : 'done';
    if (state === 'unknown') throw new UndoRefused('This was changed on another device meanwhile, so it is left as it is.');
    if (state === 'done') open = null;
    return state;
  };
  return {
    words: o.words,
    undo: async () => {
      if ((await settle()) === 'never') return;
      const undone = await undo();
      return o.text?.(undone);
    },
  };
}

/** What the bar says when nobody answered the undo itself. */
export const MAYBE_UNDONE = "The server didn't answer, so this may be undone already. You can safely try again.";

/**
 * Runs `remove`, which deletes or changes the rows `ids` and returns how to undo that (null when it did nothing), and then offers the
 * undo. Throws what `remove` throws; with `about`, as NotDone.
 */
export async function withUndo(ids: string[], remove: () => Promise<Undo | Undoable | null>, about?: string): Promise<void> {
  if (holds > 0) return void (await track(remove()));
  deleting.add(ids);
  let result: Awaited<ReturnType<typeof remove>>;
  try {
    result = await track(remove());
  } catch (e) {
    const isStill = deleting.delete(ids);
    throw isStill && about ? new NotDone(e instanceof Error ? e.message : String(e), about) : e;
  }
  if (!deleting.delete(ids) || !result) return; // ended meanwhile, or nothing to undo
  const { undo, words } = typeof result === 'function' ? { undo: result, words: undefined } : result;
  const mine: Offer = { ids, undo, shown: { state: 'offered', message: null, ...(words && { words }) } };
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
  const say = (shown: UndoState) => {
    if (offer === mine || earlier.includes(mine)) show(mine, shown);
    return false;
  };
  try {
    const partly = await track(mine.undo());
    if (partly) return say({ state: 'refused', message: partly });
  } catch (e) {
    return say({ state: e instanceof UndoRefused ? 'refused' : 'failed', message: e instanceof Unanswered ? MAYBE_UNDONE : e instanceof Error ? e.message : String(e) });
  }
  earlier = earlier.filter((o) => o !== mine);
  if (offer === mine) close();
  return true;
}

// ---------- The bottom of the screen ----------

let barHeight = 0;
/** The bar tells how high it is, 0 when there is none. */
export function setUndoHeight(height: number): void {
  if (height === barHeight) return;
  barHeight = height;
  tell();
}
/** The room that a list leaves below its last row, so that the bar doesn't cover it. */
export const undoRoom = (): number => barHeight;

const covers = new Set<{ height: number }>();

/** The undo stands above a bar of this height, until the returned function is called. */
export function coverBottom(height: number): () => void {
  const mine = { height };
  covers.add(mine);
  tell();
  return () => {
    covers.delete(mine);
    tell();
  };
}
export const bottomCover = (): number => Math.max(0, ...[...covers].map((c) => c.height));
