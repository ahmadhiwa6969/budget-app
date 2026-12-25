import { uuidv7 } from 'uuidv7';
import { isJpeg, isPhotoId, parseReceipts, readReceipt, type Receipt, RECEIPT_MAX_BYTES, RECEIPT_PREFIX, removedReceipts } from '../domain/receipts';
import type { BudgetSetting, Transaction } from '../domain/types';
import { openReceiptFiles, type ReceiptFiles } from '../platform/receiptFiles';
import { type ReceiptRemote, RemoteError } from './receiptRemote';
import { createReceiptServices } from './receiptServices';
import type { Repository } from './repository';
import { clearSettings, type Db, getSetting, notifyEach, readBudgetSettings, readOutbox, readRows, readSettings, setSetting } from './sqliteRepository';
import { KEY_BUDGET_CREATED } from './sync/syncEngine';

export const NOT_A_PHOTO = "This photo can't be used. Try another one.";
export const PHOTO_TOO_BIG = 'This photo is too big. Try another one.';

/**
 * Why a photo is not on the server: `waiting` goes up by itself; `refused` by the server, tried again once a day or by retry();
 * `phone-only`: there is no account.
 */
export type UploadState = 'waiting' | 'refused' | 'phone-only';
/** `missing`: neither here nor on the server, perhaps not uploaded yet by the phone that took it. `unreachable`: try again later. */
export type Picture = { state: 'ready'; uri: string } | { state: 'missing' } | { state: 'unreachable' };
/** A JPEG of at most RECEIPT_MAX_BYTES. The same `id` twice is one photo, for a try that is repeated. */
export type NewPhoto = { transactionId: string; bytes: Uint8Array; width: number; height: number; id?: string };

const MINUTE = 60_000;
const HOUR = 60 * MINUTE;
/** How long the server keeps the picture of a photo that was removed, from when this phone first saw that it was. */
export const KEEP_REMOVED_MS = 24 * HOUR;
const REFUSED_AGAIN_MS = 24 * HOUR;
const CACHE_BYTES = 100 * 1024 * 1024;
/** After a picture wasn't found or not reached, the server isn't asked for it again for so long. */
const ASK_AGAIN_MS = 5000;
const REMOVE_AT_ONCE = 100;

/** Local settings, each followed by the id of a photo. */
const REFUSED = 'receipts.refused.';
const REMOVED = 'receipts.removed.';
const SEEN = 'receipts.seen.';
type Removed = { removedAt: string; seenAt: number; isDone?: boolean };

export type ReceiptQueueDeps = {
  db: Db;
  repo: Repository;
  budgetId: string;
  openFiles: () => Promise<ReceiptFiles>;
  /** Null without an account. */
  remote: ReceiptRemote | null;
  now?: () => number;
  cacheBytes?: number;
};
export type RunOptions = {
  /** The last sync got and sent everything. Only then are pictures deleted from the server. */
  isFresh?: boolean;
  /** Don't wait for the time of the next try, except for what was refused. */
  isUrgent?: boolean;
};

/** The photos that exist for the owner: neither removed nor on a payment that is gone. */
async function wantedPhotos(db: Db, budgetId: string): Promise<Map<string, Receipt>> {
  const all = parseReceipts(await readBudgetSettings(db, budgetId, RECEIPT_PREFIX));
  const payments = all.length ? ((await readRows(db, 'transactions', [...new Set(all.map((r) => r.transactionId))])) as Transaction[]) : [];
  const live = new Set(payments.filter((t) => !t.deleted).map((t) => t.id));
  return new Map(all.filter((r) => live.has(r.transactionId)).map((r) => [r.id, r]));
}

/** How many photos would be lost if the pictures on this phone were deleted now. */
export async function countUnsentPhotos(db: Db, budgetId: string): Promise<number> {
  const waiting = (await openReceiptFiles(budgetId)()).list().filter((f) => f.state === 'waiting');
  if (!waiting.length) return 0;
  const wanted = await wantedPhotos(db, budgetId);
  return waiting.filter((f) => wanted.has(f.id)).length;
}

/**
 * The photos of a phone. The list of what is to be uploaded is the folder itself (receiptFiles.ts), and what is to be deleted from the
 * server is in the rows, so there is nothing to lose when the app is closed. Nothing here is logged: it would name photos.
 */
export function createReceiptQueue({ db, repo, budgetId, openFiles, remote, now = Date.now, cacheBytes = CACHE_BYTES }: ReceiptQueueDeps) {
  const services = createReceiptServices(repo);
  const listeners = new Set<() => void>();
  const changed = () => notifyEach(listeners);

  let opened: Promise<ReceiptFiles> | null = null;
  const files = () =>
    (opened ??= openFiles().catch((e) => {
      opened = null;
      throw e;
    }));

  // Waits between tries, by photo; one for all deletions.
  const waits = new Map<string, { until: number; ms: number }>();
  const DELETIONS = 'deletions';
  const mustWait = (key: string) => (waits.get(key)?.until ?? 0) > now();
  function waitLonger(key: string): void {
    const ms = Math.min((waits.get(key)?.ms ?? MINUTE / 2) * 2, HOUR);
    waits.set(key, { ms, until: now() + ms });
  }

  let isStopped = false;
  let endWaiting = () => {};
  let stopped = new Promise<never>(() => {});
  function arm() {
    stopped = new Promise((_, reject) => (endWaiting = () => reject(new RemoteError('offline'))));
    stopped.catch(() => {}); // when nobody waits for it
  }
  arm();
  /** What `work` gives, unless the queue is stopped before. */
  const untilStopped = <T>(work: Promise<T>): Promise<T> => Promise.race([work, stopped]);

  /** Deletes from the server, and here, what the owner removed a day ago. False when there is no connection. */
  async function sweep(isFresh: boolean): Promise<boolean> {
    // Changes that weren't sent, those of a restore among them, may be about these very photos.
    if (remote && (!isFresh || (await readOutbox(db, 1)).length > 0)) return true;
    const rows = await readBudgetSettings(db, budgetId, RECEIPT_PREFIX);
    // The web removes in two writes, and was cut off after the first.
    for (const row of rows) if (!row.deleted && readReceipt(row)?.removedAt) await services.finishRemoval(row.id);

    const known = await readSettings(db, REMOVED);
    const due: Receipt['id'][] = [];
    for (const { id, removedAt } of removedReceipts(rows)) {
      const before: Removed | null = known.has(id) ? JSON.parse(known.get(id)!) : null;
      // By the clock of this phone alone, from when it saw it. A clock that was set back begins again.
      if (before?.removedAt !== removedAt || before.seenAt > now()) await setSetting(db, REMOVED + id, JSON.stringify({ removedAt, seenAt: now() } satisfies Removed));
      else if (!before.isDone && now() - before.seenAt >= KEEP_REMOVED_MS) due.push(id);
    }
    if (mustWait(DELETIONS)) return true;
    for (let i = 0; i < due.length && !isStopped; i += REMOVE_AT_ONCE) {
      // Read again, for one that was given back meanwhile.
      const removed = new Map(removedReceipts(await readBudgetSettings(db, budgetId, RECEIPT_PREFIX)).map((r) => [r.id, r.removedAt]));
      const ids = due.slice(i, i + REMOVE_AT_ONCE).filter((id) => removed.has(id));
      if (!ids.length) continue;
      try {
        if (remote) await untilStopped(remote.remove(ids));
        const f = await files();
        for (const id of ids) {
          f.delete(id);
          await forget(id);
          if (remote) await setSetting(db, REMOVED + id, JSON.stringify({ removedAt: removed.get(id)!, seenAt: now(), isDone: true } satisfies Removed));
        }
        waits.delete(DELETIONS);
      } catch (e) {
        waitLonger(DELETIONS);
        return !(e instanceof RemoteError && e.kind === 'offline');
      }
    }
    return true;
  }

  async function forget(id: string): Promise<void> {
    waits.delete(id);
    await clearSettings(db, REFUSED + id);
    await clearSettings(db, SEEN + id);
  }

  async function refuse(id: string): Promise<void> {
    await setSetting(db, REFUSED + id, `${now()}`);
    changed();
  }

  /** Goes through what waits, looking again after each, so that one that was added meanwhile goes too. */
  async function uploadAll(isUrgent: boolean): Promise<void> {
    if (!remote || (await getSetting(db, KEY_BUDGET_CREATED)) !== '1') return;
    const f = await files();
    const tried = new Set<string>();
    while (!isStopped) {
      const waiting = f.list().filter((x) => x.state === 'waiting' && !tried.has(x.id) && (isUrgent || !mustWait(x.id)));
      if (!waiting.length) return;
      const wanted = await wantedPhotos(db, budgetId);
      const refused = await readSettings(db, REFUSED);
      const isRefused = (id: string) => {
        const age = now() - Number(refused.get(id) ?? -Infinity);
        return age >= 0 && age < REFUSED_AGAIN_MS;
      };
      const next = waiting.map((x) => x.id).sort().find((id) => wanted.has(id) && !isRefused(id));
      if (next === undefined || isStopped) return;
      tried.add(next);
      try {
        const bytes = await f.read(next);
        if (!isJpeg(bytes)) {
          await refuse(next); // damaged on the phone
          continue;
        }
        await untilStopped(remote.upload(next, bytes));
        f.markUploaded(next);
        await forget(next);
        changed();
      } catch (e) {
        const kind = e instanceof RemoteError ? e.kind : 'later';
        if (kind === 'refused') {
          await refuse(next);
          continue;
        }
        if (isStopped) return;
        waitLonger(next);
        if (kind === 'offline') return;
      }
    }
  }

  /** `keep` was just asked for. */
  async function evict(keep?: string): Promise<void> {
    const f = await files();
    const cached = f.list().filter((x) => x.state === 'cached');
    let total = cached.reduce((sum, x) => sum + x.size, 0);
    if (total <= cacheBytes) return;
    const seen = await readSettings(db, SEEN);
    const lastSeen = (x: (typeof cached)[number]) => Math.max(x.changedAt, Number(seen.get(x.id) ?? 0));
    for (const x of cached.sort((a, b) => lastSeen(a) - lastSeen(b))) {
      if (total <= cacheBytes) return;
      if (x.id === keep) continue;
      f.delete(x.id);
      await clearSettings(db, SEEN + x.id);
      total -= x.size;
    }
  }

  /** Files whose row was never written, because the app was closed in between. */
  async function dropStrays(): Promise<void> {
    const f = await files();
    f.tidy();
    const old = f.list().filter((x) => x.state === 'waiting' && now() - x.changedAt > KEEP_REMOVED_MS);
    if (!old.length) return;
    const rows = new Set((await readBudgetSettings(db, budgetId, RECEIPT_PREFIX)).map((r) => r.key.slice(RECEIPT_PREFIX.length)));
    for (const x of old) if (!rows.has(x.id)) f.delete(x.id);
  }

  async function runOnce({ isFresh = false, isUrgent = false }: RunOptions): Promise<void> {
    // Each step for itself: one that can't be done now doesn't keep the others from it.
    await dropStrays().catch(() => {});
    if (isStopped) return;
    const isOnline = await sweep(isFresh).catch(() => true);
    if (isOnline && !isStopped) await uploadAll(isUrgent).catch(() => {});
    if (!isStopped) await evict().catch(() => {});
  }

  let current: { options: RunOptions; done: Promise<void> } | null = null;
  let following: { options: RunOptions; done: Promise<void> } | null = null;

  function start(options: RunOptions): Promise<void> {
    const mine = { options, done: Promise.resolve() };
    mine.done = runOnce(options).finally(() => {
      if (current === mine) current = null;
    });
    current = mine;
    return mine.done;
  }

  /** One at a time. A call during a run joins it, or follows it when it asks for more. Never throws. */
  function run(options: RunOptions = {}): Promise<void> {
    if (isStopped) return Promise.resolve();
    if (!current) return start(options);
    const hasAll = (o: RunOptions) => (!options.isFresh || o.isFresh) && (!options.isUrgent || o.isUrgent);
    if (following) {
      following.options = { isFresh: following.options.isFresh || options.isFresh, isUrgent: following.options.isUrgent || options.isUrgent };
      return following.done;
    }
    if (hasAll(current.options)) return current.done;
    const next = { options, done: Promise.resolve() };
    next.done = current.done.then(() => {
      following = null;
      return isStopped ? undefined : start(next.options);
    });
    following = next;
    return next.done;
  }

  const looking = new Map<string, Promise<Picture>>();
  const failed = new Map<string, { at: number; picture: Picture }>();

  async function look(id: string): Promise<Picture> {
    const f = await files();
    const here = f.uri(id);
    if (here) {
      const seen = Number((await getSetting(db, SEEN + id)) ?? 0);
      if (Math.abs(now() - seen) > HOUR) await setSetting(db, SEEN + id, `${now()}`);
      return { state: 'ready', uri: here };
    }
    if (!remote) return { state: 'missing' };
    const before = failed.get(id);
    if (before && Math.abs(now() - before.at) < ASK_AGAIN_MS) return before.picture;
    const fail = (picture: Picture) => {
      failed.set(id, { at: now(), picture });
      return picture;
    };
    try {
      const bytes = isStopped ? null : await untilStopped(remote.download(id));
      if (isStopped) return { state: 'unreachable' };
      if (!bytes) return fail({ state: 'missing' });
      await f.save(id, bytes, 'cached');
    } catch {
      return fail({ state: 'unreachable' });
    }
    failed.delete(id);
    await setSetting(db, SEEN + id, `${now()}`);
    await evict(id).catch(() => {});
    const uri = f.uri(id);
    return uri ? { state: 'ready', uri } : { state: 'unreachable' };
  }

  return {
    /** Saves the picture, then its row. When it throws, the photo isn't there, and the message is for the owner. */
    async add({ transactionId, bytes, width, height, id = uuidv7() }: NewPhoto): Promise<Receipt> {
      if (!isJpeg(bytes)) throw new Error(NOT_A_PHOTO);
      if (bytes.length > RECEIPT_MAX_BYTES) throw new Error(PHOTO_TOO_BIG);
      await services.checkNewReceipt(transactionId, id);
      const f = await files();
      await f.save(id, bytes, 'waiting');
      try {
        const saved = await services.addReceipt({ id, transactionId, size: bytes.length, width, height });
        changed();
        return saved;
      } catch (e) {
        const rows = await readBudgetSettings(db, budgetId, RECEIPT_PREFIX + id).catch(() => null);
        if (rows && !rows.length)
          try {
            f.delete(id);
          } catch {
            /* dropStrays() does it */
          }
        throw e;
      }
    },
    /** The row at once; the pictures a day later. */
    remove: (id: string): Promise<void> => services.removeReceipt(id),
    undoRemove: (id: string): Promise<void> => services.undoRemoveReceipt(id),

    /** Where to show it from. Asks the server when it isn't on the phone. Never throws. */
    picture(id: string): Promise<Picture> {
      if (!isPhotoId(id)) return Promise.resolve({ state: 'missing' });
      let run = looking.get(id);
      if (!run) {
        run = look(id)
          .catch((): Picture => ({ state: 'unreachable' }))
          .finally(() => looking.delete(id));
        looking.set(id, run);
      }
      return run;
    },

    /** The photos that are not on the server. */
    async uploads(): Promise<Map<string, UploadState>> {
      const waiting = (await files()).list().filter((x) => x.state === 'waiting');
      if (!waiting.length) return new Map();
      const [wanted, refused] = [await wantedPhotos(db, budgetId), await readSettings(db, REFUSED)];
      const stateOf = (id: string): UploadState => (!remote ? 'phone-only' : refused.has(id) ? 'refused' : 'waiting');
      return new Map(waiting.filter((x) => wanted.has(x.id)).map((x) => [x.id, stateOf(x.id)]));
    },

    /** The owner asks for one that was refused. */
    async retry(id: string): Promise<void> {
      await forget(id);
      changed();
      await run({ isUrgent: true });
    },
    run,
    /** Resolves when nothing is going on any more, without waiting for the server. Until start(), nothing begins. */
    async stop(): Promise<void> {
      isStopped = true;
      endWaiting();
      await Promise.allSettled([current?.done, following?.done]);
    },
    start(): void {
      if (!isStopped) return;
      isStopped = false;
      arm();
    },
    /** Fires when uploads() may give another answer. The rows have their own (Repository.onChange). */
    onChange(cb: () => void): () => void {
      listeners.add(cb);
      return () => void listeners.delete(cb);
    },
  };
}
export type ReceiptQueue = ReturnType<typeof createReceiptQueue>;
