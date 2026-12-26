import { BudgetChanged, readBudget, replaceBudget, sameBudget, settleBackup } from '../../data/restore';
import { today } from '../../data/serviceUtils';
import type { Db } from '../../data/sqliteRepository';
import { type BackupSummary, countLater, type Loose, readBackup, remapBackup, summarise } from '../../domain/backup';
import { type CopyFolder, pruneCopies } from '../../platform/restoreCopies';
import type { SyncLike } from '../import/syncFirst';
import { exportOf, neededCopies, noteNeeded, openCopies, saveExport } from './copyBudget';
import { endUndo } from '../undo/undoOffer';

export const RESTORE_OFFLINE = 'Connect to the internet to restore, so this phone has your latest data first.';
export const RESTORE_SYNC_FAILED = "Your budget couldn't be synced first, so nothing was changed. Try again in a moment.";
export const COPY_FAILED = "Your present budget couldn't be saved first, so nothing was changed.";
export const RESTORE_FAILED = "Your budget couldn't be replaced, so nothing was changed.";

/**
 * How long a restore waits for a sync. One whose server stops answering ends by itself before that and says that it is offline; the
 * next begins anew. That is after up to 60 s when the login has to be renewed first, and 30 s of silence (limitedFetch.ts). The first
 * can also have much to send, and it can be left; the two just before the replacement have next to nothing to do.
 */
const FIRST_SYNC_MS = 180_000;
const LAST_SYNC_MS = 100_000;

/** What a restore needs from the app. `useRestoreDeps` gives it; null where restore doesn't work (the web). */
export type RestoreDeps = {
  db: Db;
  budgetId: string;
  sync: SyncLike;
  /** Lets the app's own writers finish: rates, due schedules, captured payments. Never rejects. */
  settle(): Promise<void>;
  folder(): Promise<CopyFolder>;
};

export type PreparedRestore = {
  /** The file; `leftOut` counts settings that can't be restored. */
  file: BackupSummary & { exportedAt: string; hasChecksum: boolean; loose: Loose; leftOut: number };
  app: BackupSummary;
  /** Transactions in the app that are newer than the file's last one. */
  later: number;
  /** Scheduled payments that the restore enters, to be approved. */
  entered: number;
  /** Saves the present budget as a file and checks that file. Once is enough: `replace` does it when it wasn't done. */
  copy(): Promise<void>;
  /**
   * Replaces the budget. When it rejects nothing was changed, and it can be called again, except after CHANGED_MEANWHILE.
   * `onAsk` is waited for just before the database is asked. Until then `cancel` stops it.
   */
  replace(onAsk?: () => Promise<void>): Promise<void>;
  /** The owner gave up: deletes the copy made for this restore. Does nothing once `replace` has reached the database. */
  cancel(): Promise<void>;
};

/** A run that ends after its time does no harm: it only syncs, and nobody waits for it any more. */
async function syncCleanly(sync: SyncLike, limitMs: number): Promise<void> {
  if (!sync.enabled) return;
  let timer: ReturnType<typeof setTimeout> | undefined;
  const run = (async () => ((await sync.syncNow()) as { status?: unknown } | undefined)?.status)().catch(() => 'error');
  const status = await Promise.race([run, new Promise<string>((late) => (timer = setTimeout(() => late('error'), limitMs)))]);
  clearTimeout(timer);
  if (status !== 'idle') throw new Error(status === 'offline' ? RESTORE_OFFLINE : RESTORE_SYNC_FAILED);
}

/**
 * Everything of a restore before the question to the owner: checks the file `text` (which came from a strict UTF-8 decoder),
 * syncs, and reads the present budget. Changes nothing. Every message of an error from here is for the owner.
 */
export async function prepareRestore(deps: RestoreDeps, text: string): Promise<PreparedRestore> {
  const { db, budgetId, sync } = deps;
  const { backup, leftOut } = await remapBackup(await readBackup(text), budgetId);
  await syncCleanly(sync, FIRST_SYNC_MS);
  await deps.settle();
  const seen = await readBudget(db, budgetId);
  const next = await settleBackup(backup.rows, today());
  const file = summarise(backup.rows);

  let copyName: string | null = null;
  /** `sent`: the database was asked to replace, so the copy may be the only one of the old budget. */
  let state: 'open' | 'sent' | 'done' | 'cancelled' = 'open';
  /** The owner left. Apart from `state`: after a try that failed in the database, that stays `sent` to keep the copy. */
  let isGivenUp = false;
  const mustBeOpen = () => {
    if (isGivenUp || state === 'done' || state === 'cancelled') throw new Error('This restore is over.');
  };

  async function makeCopy(): Promise<void> {
    mustBeOpen();
    if (copyName !== null) return;
    if (!sameBudget(seen, await readBudget(db, budgetId))) throw new BudgetChanged();
    try {
      const now = new Date();
      copyName = await saveExport(await deps.folder(), await exportOf(seen, now), now, 'restore');
      openCopies.add(copyName);
    } catch {
      throw new Error(COPY_FAILED); // the cause can hold rows
    }
  }

  async function replaceNow(onAsk?: () => Promise<void>): Promise<void> {
    // Twice: the first may only join a run that began before another device's last change arrived.
    for (let i = 0; i < 2; i++) {
      await syncCleanly(sync, LAST_SYNC_MS);
      mustBeOpen();
    }
    await noteNeeded(db, copyName!).catch(() => {
      throw new Error(RESTORE_FAILED);
    });
    await onAsk?.();
    mustBeOpen();
    const before = state;
    state = 'sent';
    endUndo();
    try {
      await replaceBudget(db, budgetId, seen, next.rows);
    } catch (e) {
      if (!(e instanceof BudgetChanged)) throw new Error(RESTORE_FAILED); // a database error holds the values of rows
      state = before;
      throw e;
    }
    state = 'done';
    try {
      pruneCopies(await deps.folder(), copyName!, await neededCopies(db));
    } catch {
      /* the next restore does it */
    }
    openCopies.delete(copyName!);
    void deps.settle();
  }

  // Calls that meet share one run.
  let copying: Promise<void> | null = null;
  let replacing: Promise<void> | null = null;
  const copy = () => (copying ??= makeCopy().finally(() => (copying = null)));
  return {
    file: { ...file, exportedAt: backup.exportedAt, hasChecksum: backup.hasChecksum, loose: backup.loose, leftOut },
    app: summarise(seen),
    later: countLater(seen.transactions, file.latestDate),
    entered: next.entered,
    copy,
    replace: (onAsk) => (replacing ??= copy().then(() => replaceNow(onAsk)).finally(() => (replacing = null))),
    async cancel() {
      isGivenUp = true;
      if (state !== 'open') {
        if (!replacing && copyName !== null) openCopies.delete(copyName);
        return;
      }
      state = 'cancelled';
      await copying?.catch(() => undefined);
      if (copyName === null) return;
      try {
        (await deps.folder()).delete(copyName);
      } catch {
        /* one copy too many */
      }
      openCopies.delete(copyName);
    },
  };
}
