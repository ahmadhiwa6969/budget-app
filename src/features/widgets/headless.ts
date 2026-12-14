/**
 * Draining the widget queue. Runs as the headless JS task the widget's SaveTaskService starts
 * (registered in index.js as HEADLESS_TASK), and from the mounted app (WidgetBridge).
 */
import { createServices } from '../../data/services';
import { deviceDbDriver, type DeviceDbDriver } from '../../data/deviceDb';
import { createSqliteRepository, getSetting } from '../../data/sqliteRepository';
import { rateGetter } from '../../domain/rates';
import type { Account, RateEntry } from '../../domain/types';
import { completeEntries, logSaveEvent, markStalled, takePending } from '../../platform/widgets';
import { moneyLabel } from '../accounts/balances';
import { autoEnterSafely } from '../schedules/autoEnter';
import { processPending, type EntryResult, type WidgetEntry } from './entries';
import { getLiveTarget, snapshotGeneration, type WidgetTarget } from './liveTarget';
import { publishSnapshot } from './publish';

const KEY_BUDGET = 'budget.id'; // the session's setting for the signed-in budget
const NO_BUDGET = 'Open Budget to get started';

/** Opens the device database and builds a target from it; null when no budget has been set up. */
export async function bootstrapTarget(driver: DeviceDbDriver = deviceDbDriver): Promise<WidgetTarget | null> {
  const db = await driver.open();
  try {
    const budgetId = await getSetting(db, KEY_BUDGET);
    if (!budgetId) {
      await closeBootstrapped({ db } as WidgetTarget); // nothing will use this connection
      return null;
    }
    const repo = createSqliteRepository(db, budgetId);
    const rates = { current: await repo.list<RateEntry>('rates') };
    const getRate = rateGetter(rates);
    return { repo, services: createServices(repo, getRate), budgetId, getRate, db };
  } catch (e) {
    await closeBootstrapped({ db } as WidgetTarget); // a failed read must not leak the connection
    throw e;
  }
}

async function closeBootstrapped(target: WidgetTarget): Promise<void> {
  try {
    await (target.db as { $client?: { closeAsync?: () => Promise<void> } } | null)?.$client?.closeAsync?.();
  } catch (e) {
    console.warn('Widgets: could not close the database:', e);
  }
}

/** A widget entry that was not saved, for the app to show: its amount ("IQD 25,000") and the error. */
export type FailedWidgetEntry = { entry: WidgetEntry; amountText: string; error: string };

/** The amount in the currency it was typed in: the liability's for Borrowed, else the account's. */
async function amountText(target: WidgetTarget | null, e: WidgetEntry): Promise<string> {
  try {
    const id = e.kind === 'borrowed' ? e.personId : e.accountId;
    const account = target && id ? await target.repo.get<Account>('accounts', id) : null;
    if (account) return moneyLabel(e.amount, account.currency);
  } catch {
    // fall through
  }
  return String(e.amount);
}

async function failures(target: WidgetTarget | null, entries: WidgetEntry[], results: EntryResult[]): Promise<FailedWidgetEntry[]> {
  const out: FailedWidgetEntry[] = [];
  for (const r of results) {
    const entry = entries.find((e) => e.clientId === r.clientId);
    if (!r.ok && entry) out.push({ entry, amountText: await amountText(target, entry), error: r.error });
  }
  return out;
}

async function drainOnce(): Promise<FailedWidgetEntry[]> {
  const entries = await takePending();
  const live = getLiveTarget();
  const target = live ?? (await bootstrapTarget());
  if (!target) {
    if (entries.length === 0) return [];
    const results: EntryResult[] = entries.map((e) => ({ clientId: e.clientId, ok: false, error: NO_BUDGET }));
    await completeEntries(results);
    return failures(null, entries, results);
  }
  try {
    let failed: FailedWidgetEntry[] = [];
    if (entries.length > 0) {
      const results = await processPending(target, entries);
      await completeEntries(results);
      failed = await failures(target, entries, results);
    }
    const generation = snapshotGeneration();
    // App closed: enter what is due so the snapshot includes it. The mounted app enters due rows
    // itself, after its sync has pulled other devices' changes (Decision 16).
    if (!live) await autoEnterSafely(target.services);
    // Signed out / switched while this ran: the snapshot was cleared, do not bring it back.
    if (live && getLiveTarget() !== live) return failed;
    await publishSnapshot(target.repo, target.budgetId, target.db, generation);
    return failed;
  } finally {
    if (!live) await closeBootstrapped(target); // only the connection this run opened
  }
}

let inFlight: Promise<FailedWidgetEntry[]> | null = null;
let again = false;

/**
 * Applies the queued widget entries (live target, else bootstrapped from the device DB), removes them
 * from the queue, then publishes a fresh snapshot. Callers share one run; a call made during a run
 * makes it go round once more, so entries queued meanwhile are not left behind. Resolves with the
 * entries that failed, so the mounted app can tell the user.
 */
export function runWidgetSave(): Promise<FailedWidgetEntry[]> {
  if (inFlight) {
    again = true;
    return inFlight;
  }
  inFlight = (async () => {
    const failed: FailedWidgetEntry[] = [];
    try {
      do {
        again = false;
        failed.push(...(await drainOnce()));
      } while (again);
      return failed;
    } finally {
      inFlight = null;
    }
  })();
  return inFlight;
}

function message(e: unknown): string {
  return e instanceof Error ? `${e.name}: ${e.message}` : String(e);
}

/**
 * The headless task SaveTaskService runs. Logs each step to the widget save log. An error leaves the
 * entries queued (the app applies them when opened; clientIds keep that idempotent) and turns the
 * widgets' "Saving…" into "Couldn't start saving — open Budget to finish". It resolves either way, so
 * the service stops at once instead of waiting for the task timeout.
 */
export async function widgetSaveTask(_data: unknown): Promise<void> {
  await logSaveEvent('JS task entered');
  try {
    const failed = await runWidgetSave();
    await logSaveEvent(failed.length ? `JS done: ${failed.length} not saved (${failed[0].error})` : 'JS done');
  } catch (e) {
    console.warn('Widgets: the save task failed:', e);
    await logSaveEvent(`JS error: ${message(e)}`);
    await markStalled();
  }
}
