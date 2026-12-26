import { uuidv7 } from 'uuidv7';
import { isJpeg, isPhotoId, parseReceipts, readReceipt, type Receipt, RECEIPT_PREFIX, removedReceipts } from '../domain/receipts';
import type { BudgetSetting, Transaction } from '../domain/types';
import { openReceiptFiles, type ReceiptFiles } from '../platform/receiptFiles';
import { type ReceiptRemote, RemoteError } from './receiptRemote';
import { createReceiptServices } from './receiptServices';
import { checkPhoto, type NewPhoto, type Picture, type ReceiptStore, type RunOptions, type UploadState } from './receiptStore';
import type { Repository } from './repository';
import { clearSettings, type Db, getSetting, notifyEach, readBudgetSettings, readOutbox, readRows, readSettings, setSetting } from './sqliteRepository';
import { KEY_BUDGET_CREATED } from './sync/syncEngine';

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
const STRAY = 'receipts.stray.';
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
export function createReceiptQueue({ db, repo, budgetId, openFiles, remote, now = () => Date.now(), cacheBytes = CACHE_BYTES }: ReceiptQueueDeps): ReceiptStore {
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
  /** Ends the request that is under way, when the queue is stopped. */
  let ending = new AbortController();

  /** Deletes from the server, and then here, what the owner removed a day ago. False when there is no connection. */
  async function sweep(): Promise<boolean> {
    const rows = await readBudgetSettings(db, budgetId, RECEIPT_PREFIX);
    // The web once removed in two writes, and could be cut off after the first.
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
      try {
        const f = await files();
        const removed = new Map(removedReceipts(rows).map((r) => [r.id, r.removedAt]));
        // Read again, for one that was given back meanwhile. From here on the phone's copy may be the last: whatever becomes of the
        // answer, it is kept as one that isn't on the server, and goes up again if the photo is given back.
        const ids = await services.dropRemoved(due.slice(i, i + REMOVE_AT_ONCE), f.markWaiting);
        if (!ids.length) continue;
        if (remote) await remote.remove(ids, ending.signal);
        for (const id of await services.dropRemoved(ids, f.delete)) {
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
        await remote.upload(next, bytes, ending.signal);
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

  /**
   * Deletes waiting files a day after this phone first saw that they have no living row: a restore took it away, or the app was closed
   * before it was written. What the owner removed is left to sweep(), which knows when the server's picture is gone.
   */
  async function dropStrays(): Promise<void> {
    const f = await files();
    const waiting = f.list().filter((x) => x.state === 'waiting');
    const since = await readSettings(db, STRAY);
    if (!waiting.length && !since.size) return;
    const rows = await readBudgetSettings(db, budgetId, RECEIPT_PREFIX);
    const idOf = (r: BudgetSetting) => r.key.slice(RECEIPT_PREFIX.length);
    const kept = new Set(rows.filter((r) => !r.deleted).map(idOf));
    const done = await readSettings(db, REMOVED);
    for (const { id } of removedReceipts(rows)) if (!done.has(id) || !(JSON.parse(done.get(id)!) as Removed).isDone) kept.add(id);
    const strays = new Set(waiting.map((x) => x.id).filter((id) => !kept.has(id)));
    for (const id of since.keys()) if (!strays.has(id)) await clearSettings(db, STRAY + id);
    for (const id of strays) {
      const first = Number(since.get(id) ?? Infinity);
      if (first > now()) await setSetting(db, STRAY + id, `${now()}`);
      else if (now() - first >= KEEP_REMOVED_MS) {
        f.delete(id);
        await clearSettings(db, STRAY + id);
      }
    }
  }

  async function runOnce({ isFresh = false, isUrgent = false }: RunOptions): Promise<void> {
    // Each step for itself: one that can't be done now doesn't keep the others from it.
    await files().then((f) => f.tidy()).catch(() => {});
    // Changes that weren't sent, those of a restore among them, may be about the very photos that would be deleted.
    const mayDelete = !remote || (isFresh && (await readOutbox(db, 1).then((o) => o.length === 0, () => false)));
    if (mayDelete && !isStopped) await dropStrays().catch(() => {});
    const isOnline = !mayDelete || isStopped || (await sweep().catch(() => true));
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

  /** Only the order in which copies go depends on it, so a phone that is full still shows the picture. */
  async function noteSeen(id: string): Promise<void> {
    try {
      const seen = Number((await getSetting(db, SEEN + id)) ?? 0);
      if (Math.abs(now() - seen) > HOUR) await setSetting(db, SEEN + id, `${now()}`);
    } catch {
      /* see above */
    }
  }

  async function look(id: string): Promise<Picture> {
    const f = await files();
    const here = f.uri(id);
    if (here) {
      await noteSeen(id);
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
      const bytes = isStopped ? null : await remote.download(id, ending.signal);
      if (isStopped) return { state: 'unreachable' };
      if (!bytes) return fail({ state: 'missing' });
      await f.save(id, bytes, 'cached');
    } catch {
      return fail({ state: 'unreachable' });
    }
    failed.delete(id);
    await noteSeen(id);
    await evict(id).catch(() => {});
    const uri = f.uri(id);
    return uri ? { state: 'ready', uri } : { state: 'unreachable' };
  }

  return {
    // The picture first: a row without one would look like a photo that is lost.
    async add({ transactionId, bytes, width, height, id = uuidv7() }: NewPhoto): Promise<Receipt> {
      checkPhoto(bytes);
      const photo = { id, transactionId, size: bytes.length, width, height };
      await services.checkNewReceipt(photo);
      const f = await files();
      await f.save(id, bytes, 'waiting');
      try {
        const saved = await services.addReceipt(photo);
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
    remove: (id: string): Promise<void> => services.removeReceipt(id),
    undoRemove: (id: string): Promise<void> => services.undoRemoveReceipt(id),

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

    async uploads(): Promise<Map<string, UploadState>> {
      const waiting = (await files()).list().filter((x) => x.state === 'waiting');
      if (!waiting.length) return new Map();
      const [wanted, refused] = [await wantedPhotos(db, budgetId), await readSettings(db, REFUSED)];
      const stateOf = (id: string): UploadState => (!remote ? 'phone-only' : refused.has(id) ? 'refused' : 'waiting');
      return new Map(waiting.filter((x) => wanted.has(x.id)).map((x) => [x.id, stateOf(x.id)]));
    },

    async retry(id: string): Promise<void> {
      await forget(id);
      changed();
      await run({ isUrgent: true });
    },
    run,
    async stop(): Promise<void> {
      isStopped = true;
      ending.abort();
      await Promise.allSettled([current?.done, following?.done]);
    },
    start(): void {
      if (!isStopped) return;
      isStopped = false;
      ending = new AbortController();
    },
    onChange(cb: () => void): () => void {
      listeners.add(cb);
      return () => void listeners.delete(cb);
    },
  };
}
