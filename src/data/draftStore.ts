import { eq } from 'drizzle-orm';
import { type DraftPhoto, draftText, isDraftEmpty, isDraftFresh, parseDraft, type PaymentDraft } from '../domain/draft';
import { RECEIPT_LIMIT } from '../domain/receipts';
import { settings } from './schema';
import { type Db, exclusive, notifyEach } from './sqliteRepository';

/** One row of the phone's own `settings`, which are never synced or exported. */
export const DRAFT_KEY = 'draft.payment';

export const ALREADY_SAVED = 'This payment is already saved.';

/** Runs inside the transaction that writes a payment, so that both happen or neither. */
export type Also = () => Promise<void>;

/** The right to write a draft. It ends for every open form when the data goes. */
export type DraftPass = object;

/**
 * The unfinished payment on this phone. Everything that touches the row runs in turn with all other work on the database, and looks
 * at the state of that moment, so that a write that had to wait can't bring back a draft that is gone.
 */
export type DraftStore = {
  /** Reads the row once the budget is known, and deletes one that is of no use. Never throws. */
  load(budgetId: string): Promise<PaymentDraft | null>;
  /** From now on it can be offered. */
  open(): void;
  /** What Home can offer: not what an open form holds. The same object until it changes. */
  offered(): PaymentDraft | null;
  /** The photos of the stored draft. */
  photos(): DraftPhoto[];
  onChange(cb: () => void): () => void;
  /** Its form is open. */
  hold(id: string): void;
  release(id: string): void;
  isStored(id: string): boolean;
  pass(): DraftPass;
  /**
   * Writes nothing when `isWanted` is false once its turn has come, or, with `onlyIfFree`, over another draft. `isOpening`: the form doesn't
   * have its photos yet, so those that are stored stay, and so does the wait for the camera's answer. Rejects without details.
   */
  write(draft: PaymentDraft, o: { pass: DraftPass; isWanted: () => boolean; onlyIfFree?: boolean; isOpening?: boolean }): Promise<void>;
  /** The camera's answer for a draft whose app was closed. A photo that has no place in it isn't added. */
  endPick(id: string, photo: DraftPhoto | null): Promise<void>;
  remove(id: string): Promise<void>;
  /** Deletes one that is too old by now. */
  tidy(): Promise<void>;
  /**
   * `write` saves the payment of the draft `id`, and calls `also` in its transaction. Whatever draft there is goes with it. A payment
   * that was opened twice is refused the second time.
   */
  finish<R>(id: string, write: (also: Also) => Promise<R>): Promise<R>;
  /** For good, and no open form writes any more: the data of this budget goes. Never throws. */
  drop(): Promise<void>;
  /** The same inside the caller's transaction. Call what it returns when that has ended. */
  dropInTransaction(): Promise<(isCommitted: boolean) => void>;
};

/** A database error carries the values of the row, so it is dropped. */
export const DRAFT_NOT_KEPT = 'The unfinished payment could not be kept on this phone.';

const stores = new WeakMap<object, DraftStore>();
/** One store, and one set of listeners, per database. */
export function draftStore(db: Db): DraftStore {
  let store = stores.get(db);
  if (!store) stores.set(db, (store = createStore(db)));
  return store;
}

function createStore(db: Db): DraftStore {
  const d = db as any;
  const listeners = new Set<() => void>();
  const held = new Set<string>();
  const finished = new Set<string>();
  /** The saves that run: whether they fail. */
  const saving = new Map<string, Promise<boolean>>();
  let stored: PaymentDraft | null = null;
  let isOpen = false;
  let pass: DraftPass = {};
  const announce = () => notifyEach(listeners);

  // The caller has the lock for these.
  const isRow = eq(settings.key, DRAFT_KEY);
  const text = async (): Promise<unknown> => (await d.select().from(settings).where(isRow).limit(1))[0]?.value;
  const erase = async () => {
    await d.delete(settings).where(isRow);
    stored = null;
  };
  const put = async (draft: PaymentDraft) => {
    const value = draftText(draft);
    await d.insert(settings).values({ key: DRAFT_KEY, value }).onConflictDoUpdate({ target: settings.key, set: { value } });
    stored = draft;
  };
  /**
   * For a transaction that can still be undone: `stored` stays until `end`, or the files of its photos would have no owner for a moment.
   * A draft that another writer has put there by then is left alone.
   */
  const eraseIn = async () => {
    const before = stored;
    await d.delete(settings).where(isRow);
    return { end: () => void (stored === before && (stored = null)) };
  };

  return {
    async load(budgetId) {
      try {
        await exclusive(db, async () => {
          const value = await text();
          const draft = typeof value === 'string' ? parseDraft(value) : null;
          const isUseful = draft && isDraftFresh(draft, Date.now()) && draft.budgetId === budgetId;
          stored = isUseful ? draft : null;
          if (!isUseful && value !== undefined) await erase();
        });
      } catch {
        stored = null;
      }
      return stored;
    },
    open() {
      isOpen = true;
      announce();
    },
    offered: () => (isOpen && stored && !isDraftEmpty(stored) && !held.has(stored.id) && isDraftFresh(stored, Date.now()) ? stored : null),
    photos: () => stored?.photos ?? [],
    onChange(cb) {
      listeners.add(cb);
      return () => {
        listeners.delete(cb);
      };
    },
    hold(id) {
      held.add(id);
      announce();
    },
    release(id) {
      held.delete(id);
      announce();
    },
    isStored: (id) => stored?.id === id,
    pass: () => pass,
    async write(draft, { pass: mine, isWanted, onlyIfFree = false, isOpening = false }) {
      /** Gives the save it has to wait for, if there is one. `seen`: what was stored at the first try; another form's draft since then stays. */
      const attempt = (seen?: PaymentDraft | null) =>
        exclusive(db, async () => {
          if (mine !== pass || !isWanted()) return null;
          if (finished.has(draft.id)) return { isFailed: saving.get(draft.id), stored };
          if (seen !== undefined && stored !== seen && stored?.id !== draft.id) return null;
          if (onlyIfFree && stored?.id !== draft.id && (await text()) !== undefined) return null;
          const before = isOpening && stored?.id === draft.id ? stored : null;
          await put(before ? { ...draft, photos: before.photos, isPicking: before.isPicking } : draft);
          return null;
        });
      try {
        // A save that fails at its COMMIT gives the database on before it knows: this write can come in between.
        const save = await attempt();
        if (await save?.isFailed) await attempt(save!.stored);
      } catch {
        throw new Error(DRAFT_NOT_KEPT);
      }
      announce();
    },
    async endPick(id, photo) {
      await exclusive(db, async () => {
        if (stored?.id !== id || (await text()) === undefined) return;
        const isAdding = photo !== null && stored.photos.length < RECEIPT_LIMIT;
        const draft = { ...stored, isPicking: false, photos: isAdding ? [...stored.photos, photo] : stored.photos };
        if (isDraftEmpty(draft)) return erase();
        await put(draft);
      }).catch(() => undefined);
      announce();
    },
    async remove(id) {
      await exclusive(db, async () => {
        if (stored?.id === id) await erase();
      }).catch(() => console.warn('The unfinished payment could not be deleted.'));
      announce();
    },
    async tidy() {
      const old = stored;
      if (!old || held.has(old.id) || isDraftFresh(old, Date.now())) return;
      await this.remove(old.id);
    },
    async finish(id, write) {
      if (finished.has(id)) throw new Error(ALREADY_SAVED);
      let erased: { end(): void } | undefined;
      let ended = (_isFailed: boolean) => {};
      saving.set(id, new Promise((r) => (ended = r)));
      let isFailed = false;
      try {
        const result = await write(async () => {
          if (finished.has(id)) throw new Error(ALREADY_SAVED);
          erased = await eraseIn();
          finished.add(id);
        });
        erased?.end();
        announce();
        return result;
      } catch (e) {
        isFailed = (e as Error)?.message !== ALREADY_SAVED;
        if (isFailed) finished.delete(id);
        throw e;
      } finally {
        saving.delete(id);
        ended(isFailed);
      }
    },
    async drop() {
      pass = {}; // at once: a write that waits already is the first to see it
      stored = null;
      announce();
      await exclusive(db, erase).catch(() => console.warn('The unfinished payment could not be deleted.'));
      announce();
    },
    async dropInTransaction() {
      const before = pass;
      const mine = (pass = {});
      const erased = await eraseIn();
      return (isCommitted) => {
        if (isCommitted) erased.end();
        else if (pass === mine) pass = before;
        announce();
      };
    },
  };
}
