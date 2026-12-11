/**
 * Draining the widget queue. Runs as the headless JS task the widget's SaveTaskService starts
 * (registered in index.js as HEADLESS_TASK), and from the mounted app (WidgetBridge).
 */
import { createServices } from '../../data/services';
import { deviceDbDriver, type DeviceDbDriver } from '../../data/deviceDb';
import { createSqliteRepository, getSetting } from '../../data/sqliteRepository';
import { rateGetter } from '../../domain/rates';
import type { RateEntry } from '../../domain/types';
import { completeEntries, takePending } from '../../platform/widgets';
import { processPending } from './entries';
import { getLiveTarget, type WidgetTarget } from './liveTarget';
import { publishSnapshot } from './publish';

const KEY_BUDGET = 'budget.id'; // the session's setting for the signed-in budget
const NO_BUDGET = 'Open Budget to get started';

/** Opens the device database and builds a target from it; null when no budget has been set up. */
export async function bootstrapTarget(driver: DeviceDbDriver = deviceDbDriver): Promise<WidgetTarget | null> {
  const db = await driver.open();
  const budgetId = await getSetting(db, KEY_BUDGET);
  if (!budgetId) {
    await closeBootstrapped({ db } as WidgetTarget); // nothing will use this connection
    return null;
  }
  const repo = createSqliteRepository(db, budgetId);
  const rates = { current: await repo.list<RateEntry>('rates') };
  const getRate = rateGetter(rates);
  return { repo, services: createServices(repo, getRate), budgetId, getRate, db };
}

async function closeBootstrapped(target: WidgetTarget): Promise<void> {
  try {
    await (target.db as { $client?: { closeAsync?: () => Promise<void> } } | null)?.$client?.closeAsync?.();
  } catch (e) {
    console.warn('Widgets: could not close the database:', e);
  }
}

async function drainOnce(): Promise<void> {
  const entries = await takePending();
  const live = getLiveTarget();
  const target = live ?? (await bootstrapTarget());
  if (!target) {
    if (entries.length > 0) await completeEntries(entries.map((e) => ({ clientId: e.clientId, ok: false, error: NO_BUDGET })));
    return;
  }
  try {
    if (entries.length > 0) await completeEntries(await processPending(target, entries));
    // Signed out / switched while this ran: the snapshot was cleared, do not bring it back.
    if (live && getLiveTarget() !== live) return;
    await publishSnapshot(target.repo, target.budgetId, target.db);
  } finally {
    if (!live) await closeBootstrapped(target); // only the connection this run opened
  }
}

let inFlight: Promise<void> | null = null;
let again = false;

/**
 * Applies the queued widget entries (live target, else bootstrapped from the device DB), removes them
 * from the queue, then publishes a fresh snapshot. Callers share one run; a call made during a run
 * makes it go round once more, so entries queued meanwhile are not left behind.
 */
export function runWidgetSave(): Promise<void> {
  if (inFlight) {
    again = true;
    return inFlight;
  }
  inFlight = (async () => {
    try {
      do {
        again = false;
        await drainOnce();
      } while (again);
    } finally {
      inFlight = null;
    }
  })();
  return inFlight;
}

export async function widgetSaveTask(_data: unknown): Promise<void> {
  await runWidgetSave();
}
