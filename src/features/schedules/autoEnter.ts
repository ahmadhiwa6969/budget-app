import type { Services } from '../../data/services';
import { today } from '../../data/serviceUtils';
import type { SyncEngine } from '../../data/sync/syncEngine';

/**
 * Synced device only: runs `fn` once, when the first sync run of this session ends (status `idle`,
 * `offline` or `error` after a `syncing`), so what other devices entered or skipped is pulled
 * first when online. A failed run counts: offline must not stop due rows being entered.
 * Returns an unsubscribe.
 */
export function runAfterFirstSyncRun(engine: Pick<SyncEngine, 'status$'>, fn: () => void): () => void {
  let started = false;
  let done = false;
  let off: (() => void) | null = null;
  const stop = () => {
    off?.();
    off = null;
  };
  off = engine.status$.subscribe((status) => {
    if (done) return;
    if (status === 'syncing') {
      started = true;
      return;
    }
    if (!started) return; // the status at subscribe time is not the end of a run
    done = true;
    stop(); // a no-op when subscribe calls back at once; handled just below
    fn();
  });
  if (done) stop();
  return () => {
    done = true;
    stop();
  };
}

const inFlight = new WeakMap<Services, Promise<void>>();

/**
 * Enters every due scheduled occurrence (unapproved) and logs a failure instead of throwing, so it
 * never blocks the app or the widget task. A call while a run for the same services is in flight
 * shares that run.
 */
export function autoEnterSafely(services: Services): Promise<void> {
  const running = inFlight.get(services);
  if (running) return running;
  const run = services
    .autoEnterDue(today())
    .then(
      () => undefined,
      (e) => console.warn('Could not enter scheduled transactions:', e),
    )
    .finally(() => inFlight.delete(services));
  inFlight.set(services, run);
  return run;
}
