import type { SyncEngine } from './syncEngine';

/**
 * Synced device only: runs `fill` (the category look backfill) once, after the first sync run of
 * this app session that ends successfully. Sync is row-level last-write-wins and pushes before it
 * pulls, so a backfill on the stale local copy before then would stamp "now" on old rows and
 * overwrite looks (and other edits) made on another client. After a pull, `fill` re-reads the rows
 * and only touches those still missing an icon or colour. `fill` handles its own errors.
 * Returns an unsubscribe.
 */
export function backfillLooksAfterFirstSync(
  engine: Pick<SyncEngine, 'status$' | 'lastSyncedAt'>,
  fill: () => Promise<unknown>,
): () => void {
  let done = false;
  let off: (() => void) | null = null;
  const stop = () => {
    off?.();
    off = null;
  };
  off = engine.status$.subscribe((status) => {
    if (done || status !== 'idle' || engine.lastSyncedAt === null) return;
    done = true;
    stop(); // a no-op when subscribe calls back at once; handled just below
    fill();
  });
  if (done) stop();
  return () => {
    done = true;
    stop();
  };
}
