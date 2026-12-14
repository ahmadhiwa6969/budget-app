import type { Services } from '../../data/services';
import { today } from '../../data/serviceUtils';
import type { SyncEngine } from '../../data/sync/syncEngine';

/**
 * Synced device only: runs `fn` once, when the next sync run ends (status `idle`, `offline` or
 * `error` after a `syncing`), so what other devices entered, edited or skipped is pulled first.
 * The status reported at subscribe time counts only if it is `syncing` (a run already under way).
 * A failed run counts: being offline must not stop due rows being entered. With `startWithinMs`,
 * `fn` also runs if no run has started by then. Returns a cancel.
 */
export function runAfterNextSyncRun(
  engine: Pick<SyncEngine, 'status$'>,
  fn: () => void,
  startWithinMs?: number,
): () => void {
  let started = false;
  let done = false;
  let off: (() => void) | null = null;
  let timer: ReturnType<typeof setTimeout> | null = null;
  const stop = () => {
    off?.();
    off = null;
    if (timer) clearTimeout(timer);
    timer = null;
  };
  const finish = () => {
    done = true;
    stop();
    fn();
  };
  off = engine.status$.subscribe((status) => {
    if (done) return;
    if (status === 'syncing') started = true;
    else if (started) finish();
  });
  if (done) stop(); // finished inside subscribe, before `off` was set
  else if (startWithinMs !== undefined)
    timer = setTimeout(() => {
      timer = null;
      if (!done && !started) finish();
    }, startWithinMs);
  return () => {
    done = true;
    stop();
  };
}

/** Runs `fn` once, when this session's first sync run ends (see runAfterNextSyncRun). */
export function runAfterFirstSyncRun(engine: Pick<SyncEngine, 'status$'>, fn: () => void): () => void {
  return runAfterNextSyncRun(engine, fn);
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
