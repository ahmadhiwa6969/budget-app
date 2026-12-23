import type { Repository, TableName } from '../../data/repository';
import { BudgetChanged, readBudget, replaceBudget, sameBudget, settleBackup } from '../../data/restore';
import { today } from '../../data/serviceUtils';
import type { Db } from '../../data/sqliteRepository';
import { type BackupRows, type BackupSummary, countLater, type Loose, readBackup, remapBackup, summarise } from '../../domain/backup';
import { exportJson } from '../../platform/export';
import { type CopyFolder, pruneCopies, saveCopy } from '../../platform/restoreCopies';
import type { SyncLike } from '../import/syncFirst';

export const RESTORE_OFFLINE = 'Connect to the internet to restore, so this phone has your latest data first.';
export const RESTORE_SYNC_FAILED = "Your budget couldn't be synced first, so nothing was changed. Try again in a moment.";
export const COPY_FAILED = "Your present budget couldn't be saved first, so nothing was changed.";
export const RESTORE_FAILED = "Your budget couldn't be replaced, so nothing was changed.";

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
  /** Replaces the budget. When it rejects nothing was changed, and it can be called again, except after CHANGED_MEANWHILE. */
  replace(): Promise<void>;
  /** The owner gave up: deletes the copy made for this restore. Does nothing once `replace` has reached the database. */
  cancel(): Promise<void>;
};

async function syncCleanly(sync: SyncLike): Promise<void> {
  if (!sync.enabled) return;
  let status: unknown = 'error';
  try {
    status = ((await sync.syncNow()) as { status?: unknown } | undefined)?.status;
  } catch {
    /* 'error' */
  }
  if (status !== 'idle') throw new Error(status === 'offline' ? RESTORE_OFFLINE : RESTORE_SYNC_FAILED);
}

/** The export of these rows, read back as JSON to be sure that every value is in it. */
async function exportOf(rows: BackupRows, now: Date): Promise<string> {
  const text = await exportJson({ list: async (t: TableName) => rows[t] } as unknown as Repository, now);
  const file = JSON.parse(text) as BackupRows;
  if (!sameBudget(rows, file)) throw new Error('The export differs from the budget.');
  return text;
}

/**
 * Everything of a restore before the question to the owner: checks the file `text` (which came from a strict UTF-8 decoder),
 * syncs, and reads the present budget. Changes nothing. Every message of an error from here is for the owner.
 */
export async function prepareRestore(deps: RestoreDeps, text: string): Promise<PreparedRestore> {
  const { db, budgetId, sync } = deps;
  const { backup, leftOut } = await remapBackup(await readBackup(text), budgetId);
  await syncCleanly(sync);
  await deps.settle();
  const seen = await readBudget(db, budgetId);
  const next = await settleBackup(backup.rows, today());
  const file = summarise(backup.rows);

  let copyName: string | null = null;
  /** `sent`: the database was asked to replace, so the copy may be the only one of the old budget. */
  let state: 'open' | 'sent' | 'done' | 'cancelled' = 'open';
  const mustBeOpen = () => {
    if (state === 'done' || state === 'cancelled') throw new Error('This restore is over.');
  };

  async function makeCopy(): Promise<void> {
    mustBeOpen();
    if (copyName !== null) return;
    if (!sameBudget(seen, await readBudget(db, budgetId))) throw new BudgetChanged();
    try {
      const now = new Date();
      const written = await exportOf(seen, now);
      const prove = async (read: string) => {
        const { rows } = await readBackup(read);
        // Engines write half an emoji differently. Then the text differs, and the rows still have to be the same.
        if (read !== written && !sameBudget(rows, (await readBackup(written)).rows)) throw new Error('The copy differs.');
      };
      copyName = await saveCopy(await deps.folder(), written, prove, now);
    } catch {
      throw new Error(COPY_FAILED); // the cause can hold rows
    }
  }

  async function replaceNow(): Promise<void> {
    // Twice: the first may only join a run that began before another device's last change arrived.
    await syncCleanly(sync);
    await syncCleanly(sync);
    mustBeOpen();
    const before = state;
    state = 'sent';
    try {
      await replaceBudget(db, budgetId, seen, next.rows);
    } catch (e) {
      if (!(e instanceof BudgetChanged)) throw new Error(RESTORE_FAILED); // a database error holds the values of rows
      state = before;
      throw e;
    }
    state = 'done';
    try {
      pruneCopies(await deps.folder(), copyName!);
    } catch {
      /* the next restore does it */
    }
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
    replace: () => (replacing ??= copy().then(replaceNow).finally(() => (replacing = null))),
    async cancel() {
      if (state !== 'open') return;
      state = 'cancelled';
      await copying?.catch(() => undefined);
      if (copyName === null) return;
      try {
        (await deps.folder()).delete(copyName);
      } catch {
        /* one copy too many */
      }
    },
  };
}
