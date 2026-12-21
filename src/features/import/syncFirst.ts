/**
 * Sync-first import: on a device that syncs, the import runs only after a sync run has finished, so
 * this phone has what other devices wrote (accounts, categories, earlier imports) before it plans.
 * Local-only devices and the web (which writes straight to Supabase) have no engine and go straight on.
 */
export const SYNC_FIRST_OFFLINE = 'Connect to the internet to import, so this phone has your latest data first.';

export type SyncLike = { enabled: boolean; syncNow(): Promise<unknown> };

/**
 * Resolves once a sync run has ended cleanly. `syncNow` starts a run, or joins the run already in
 * flight and resolves when it ends (like runAfterNextSyncRun, but asking for the run instead of
 * waiting for one). Rejects with SYNC_FIRST_OFFLINE when that run ends offline or with an error.
 */
export async function syncBeforeImport(sync: SyncLike): Promise<void> {
  if (!sync.enabled) return;
  let status: unknown;
  try {
    status = ((await sync.syncNow()) as { status?: unknown } | null | undefined)?.status;
  } catch {
    status = 'error';
  }
  if (status !== 'idle') throw new Error(SYNC_FIRST_OFFLINE);
}
