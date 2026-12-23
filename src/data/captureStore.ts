import { and, eq, inArray, or, sql } from 'drizzle-orm';
import type {
  CaptureAction,
  CaptureApp,
  CaptureCurrency,
  CaptureItem,
  CaptureName,
  CaptureRule,
  CheckReason,
  ItemStatus,
  Reading,
} from '../domain/capture/types';
import { captureApps, captureItems, captureNames, captureRules } from './schema';
import { exclusive, runTx, type Db } from './sqliteRepository';

/**
 * What payment capture keeps on this phone. Message text is private: it is never logged, synced or exported, and never
 * part of an error. Do not call the store inside a `repo.transaction` callback: it would wait on that transaction.
 */
export type CaptureStore = {
  apps(): Promise<CaptureApp[]>;
  /** Replaces all apps. */
  saveApps(apps: CaptureApp[]): Promise<void>;
  /** Oldest first. */
  items(): Promise<CaptureItem[]>;
  item(id: string): Promise<CaptureItem | null>;
  /** False, and nothing changes, when the id exists. */
  addItem(i: CaptureItem): Promise<boolean>;
  updateItem(id: string, patch: Partial<Omit<CaptureItem, 'id'>>): Promise<void>;
  rules(): Promise<CaptureRule[]>;
  /** Replaces a rule with the same app and shape. */
  saveRule(r: CaptureRule): Promise<void>;
  deleteRule(id: string): Promise<void>;
  names(): Promise<CaptureName[]>;
  saveName(n: CaptureName): Promise<void>;
  /** Erases what is too old to keep. `decided` = ids of entered items whose row is approved or deleted. */
  purge(now: number, decided: Set<string>): Promise<void>;
  clear(): Promise<void>;
  onChange(cb: () => void): () => void;
};

const DAY_MS = 86_400_000;
const TEXT_KEPT_MS = 30 * DAY_MS;
const ROW_KEPT_MS = 90 * DAY_MS;
/** Ids per statement, well under SQLite's bound-parameter limit. */
const ID_CHUNK = 500;

/** The only message of an error from this file. A database error carries the values of the row, so it is dropped. */
const FAILED = 'Captured payments could not be read or saved on this phone.';

// ---------- Reading rows ----------
// SQLite does not hold a column to its type, and a later version may write values that this one does not know. A row is
// repaired where that is safe and left out where it is not; it never stops the others.

type Raw<T> = { [K in keyof T]: unknown };

// Records, so that the compiler reports a missing value.
const ACTIONS: Record<CaptureAction, true> = { spent: true, money_in: true, refund: true, move_out: true, move_in: true, ignore: true };
const CURRENCIES: Record<CaptureCurrency, true> = { IQD: true, USD: true };
const READINGS: Record<Reading, true> = { plain: true, thousands: true, decimals: true };
const STATUSES: Record<ItemStatus, true> = { waiting: true, check: true, entered: true, saved: true, done: true };
const REASONS: Record<CheckReason, true> = {
  new_message: true,
  stop_word: true,
  amount: true,
  no_account: true,
  same_again: true,
  other_side: true,
  already_entered: true,
  scheduled: true,
  money_in: true,
  new_name: true,
  failed: true,
};

const isOneOf = <T extends string>(values: Record<T, true>, v: unknown): v is T =>
  typeof v === 'string' && Object.keys(values).includes(v);
const isText = (v: unknown): v is string => typeof v === 'string';
const isTextOrNull = (v: unknown): v is string | null => v === null || isText(v);
const textOrNull = (v: unknown) => (isText(v) ? v : null);

function toApp({ pkg, label, iqdAccountId, usdAccountId }: Raw<CaptureApp>): CaptureApp | null {
  if (!isText(pkg) || !isText(label)) return null;
  return { pkg, label, iqdAccountId: textOrNull(iqdAccountId), usdAccountId: textOrNull(usdAccountId) };
}

/** A damaged rule is left out: the message then asks, where a repaired rule could enter a wrong payment. */
function toRule({ id, pkg, shape, action, amountIndex, currency, reading, payeeId, otherAccountId }: Raw<CaptureRule>): CaptureRule | null {
  if (!isText(id) || !isText(pkg) || !isText(shape) || !isTextOrNull(payeeId) || !isTextOrNull(otherAccountId)) return null;
  if (!isOneOf(ACTIONS, action) || !isOneOf(CURRENCIES, currency) || !isOneOf(READINGS, reading)) return null;
  if (typeof amountIndex !== 'number' || !Number.isInteger(amountIndex) || amountIndex < 0) return null;
  return { id, pkg, shape, action, amountIndex, currency, reading, payeeId, otherAccountId };
}

const toName = ({ key, payeeId }: Raw<CaptureName>): CaptureName | null => (isText(key) && isText(payeeId) ? { key, payeeId } : null);

function toItem(raw: Raw<CaptureItem>): CaptureItem | null {
  const { id, pkg, postedAt } = raw;
  if (!isText(id) || !isText(pkg) || typeof postedAt !== 'number') return null;
  const text = textOrNull(raw.text);
  const transactionId = textOrNull(raw.transactionId);
  // An unknown status: with a transaction it must not be entered again, and with a text the owner can still check it.
  const status = isOneOf(STATUSES, raw.status) ? raw.status : transactionId !== null ? 'entered' : text !== null ? 'check' : 'done';
  return {
    id,
    pkg,
    postedAt,
    text,
    status,
    reason: isOneOf(REASONS, raw.reason) ? raw.reason : null,
    detail: textOrNull(raw.detail),
    signedAmount: Number.isSafeInteger(raw.signedAmount) ? (raw.signedAmount as number) : null,
    currency: isOneOf(CURRENCIES, raw.currency) ? raw.currency : null,
    transactionId,
    keepBoth: raw.keepBoth === true,
  };
}

/** What the time limits leave of an item. */
function keptOf(i: CaptureItem, now: number, decided: Set<string>): 'all' | 'row' | 'nothing' {
  const age = now - i.postedAt;
  if (age > ROW_KEPT_MS) return 'nothing';
  const isTextOld = age > TEXT_KEPT_MS;
  if (i.status === 'waiting' || i.status === 'check') return isTextOld ? 'nothing' : 'all';
  // The owner is done with a saved or ignored message, so its text has no use left.
  return i.status === 'entered' && !isTextOld && !decided.has(i.id) ? 'all' : 'row';
}

const present = <T>(rows: (T | null)[]): T[] => rows.filter((r) => r !== null);

function chunksOf<T>(all: T[]): T[][] {
  const chunks: T[][] = [];
  for (let i = 0; i < all.length; i += ID_CHUNK) chunks.push(all.slice(i, i + ID_CHUNK));
  return chunks;
}

// ---------- The store ----------

const stores = new WeakMap<object, CaptureStore>();

/** One store, and one set of listeners, per database. */
export function captureStore(db: Db): CaptureStore {
  let store = stores.get(db);
  if (!store) stores.set(db, (store = createStore(db)));
  return store;
}

function createStore(db: Db): CaptureStore {
  const d = db as any;
  const listeners = new Set<() => void>();

  async function guarded<R>(run: Promise<R>): Promise<R> {
    try {
      return await run;
    } catch {
      throw new Error(FAILED);
    }
  }
  const read = <R>(fn: () => Promise<R>) => guarded(exclusive(db, fn));
  /** All of `fn` or none of it; `fn` returns whether it changed anything. */
  async function write(fn: () => Promise<boolean>): Promise<boolean> {
    const hasChanged = await guarded(runTx(db, fn));
    if (hasChanged) for (const cb of [...listeners]) cb();
    return hasChanged;
  }

  /** In the order in which they were saved. */
  const allOf = (table: typeof captureApps | typeof captureRules | typeof captureNames) => d.select().from(table).orderBy(sql`rowid`);

  return {
    apps: () => read(async () => present((await allOf(captureApps)).map(toApp))),

    async saveApps(apps) {
      await write(async () => {
        await d.delete(captureApps);
        for (const a of apps) await d.insert(captureApps).values(a);
        return true;
      });
    },

    items: () =>
      read(async () => present((await d.select().from(captureItems).orderBy(captureItems.postedAt, captureItems.id)).map(toItem))),

    item: (id) =>
      read(async () => {
        const [row] = await d.select().from(captureItems).where(eq(captureItems.id, id)).limit(1);
        return row ? toItem(row) : null;
      }),

    addItem: (i) =>
      write(async () => {
        const added = await d.insert(captureItems).values(i).onConflictDoNothing().returning({ id: captureItems.id });
        return added.length > 0;
      }),

    async updateItem(id, patch) {
      // Drizzle refuses an update without values.
      if (Object.values(patch).every((v) => v === undefined)) return;
      await write(async () => {
        const updated = await d.update(captureItems).set(patch).where(eq(captureItems.id, id)).returning({ id: captureItems.id });
        return updated.length > 0;
      });
    },

    rules: () => read(async () => present((await allOf(captureRules)).map(toRule))),

    async saveRule(r) {
      await write(async () => {
        const isSame = and(eq(captureRules.pkg, r.pkg), eq(captureRules.shape, r.shape));
        await d.delete(captureRules).where(or(isSame, eq(captureRules.id, r.id)));
        await d.insert(captureRules).values(r);
        return true;
      });
    },

    async deleteRule(id) {
      await write(async () => {
        await d.delete(captureRules).where(eq(captureRules.id, id));
        return true;
      });
    },

    names: () => read(async () => present((await allOf(captureNames)).map(toName))),

    async saveName(n) {
      await write(async () => {
        await d.insert(captureNames).values(n).onConflictDoUpdate({ target: captureNames.key, set: { payeeId: n.payeeId } });
        return true;
      });
    },

    async purge(now, decided) {
      await write(async () => {
        const gone: unknown[] = [];
        const erased: unknown[] = [];
        for (const row of await d.select().from(captureItems)) {
          const item = toItem(row);
          // A row that cannot be shown may hold a text whose age nobody knows, so it is not kept.
          const kept = item ? keptOf(item, now, decided) : 'nothing';
          if (kept === 'nothing') gone.push(row.id);
          else if (kept === 'row' && row.text !== null) erased.push(row.id);
        }
        for (const ids of chunksOf(gone)) await d.delete(captureItems).where(inArray(captureItems.id, ids as string[]));
        for (const ids of chunksOf(erased)) await d.update(captureItems).set({ text: null }).where(inArray(captureItems.id, ids as string[]));
        return gone.length + erased.length > 0;
      });
    },

    async clear() {
      await write(async () => {
        for (const table of [captureApps, captureItems, captureRules, captureNames]) await d.delete(table);
        return true;
      });
    },

    onChange(cb) {
      listeners.add(cb);
      return () => {
        listeners.delete(cb);
      };
    },
  };
}
