import { requireOptionalNativeModule } from 'expo';

import type { EntryResult, WidgetEntry } from '../features/widgets/entries';
import type { WidgetSnapshot } from '../features/widgets/types';

/** Headless JS task the widget's SaveTaskService starts (index.js registers it). */
export const HEADLESS_TASK = 'BudgetWidgetSave';

/** The Kotlin module in modules/budget-widgets. Android only: absent on web and in Jest. */
type BudgetWidgetsModule = {
  setSnapshot(json: string): Promise<void>;
  takePending(): Promise<string>;
  completeEntries(json: string): Promise<void>;
  clearAll(): Promise<void>;
  getDiagnostics?(): Promise<string>;
  logSaveEvent?(stage: string): Promise<void>;
  markStalled?(): Promise<void>;
};

/** One step of a widget save, as the native module recorded it (newest last). */
export type SaveLogEvent = { at: number; stage: string };

const native = requireOptionalNativeModule<BudgetWidgetsModule>('BudgetWidgets');

export const widgetsAvailable: boolean = native != null;

/** Stores the snapshot the widgets display and refreshes them. */
export async function setSnapshot(s: WidgetSnapshot): Promise<void> {
  await native?.setSnapshot(JSON.stringify(s));
}

/** Widget entries that have no result yet. */
export async function takePending(): Promise<WidgetEntry[]> {
  if (!native) return [];
  const json = await native.takePending();
  try {
    const parsed: unknown = json ? JSON.parse(json) : [];
    return Array.isArray(parsed) ? (parsed as WidgetEntry[]) : [];
  } catch {
    return [];
  }
}

/** Removes the entries from the queue, records each one's result for its widget, and refreshes the widgets. */
export async function completeEntries(results: EntryResult[]): Promise<void> {
  await native?.completeEntries(JSON.stringify(results));
}

/** Sign-out: empty snapshot, drop the queue and the recorded results. */
export async function clearAll(): Promise<void> {
  await native?.clearAll();
}

/** The widget save log (enqueued, service start ok / failed, JS task entered / done / error), oldest first. */
export async function getSaveLog(): Promise<SaveLogEvent[]> {
  if (!native?.getDiagnostics) return [];
  try {
    const parsed: unknown = JSON.parse((await native.getDiagnostics()) || '[]');
    if (!Array.isArray(parsed)) return [];
    return parsed.filter(
      (e): e is SaveLogEvent => !!e && typeof e.at === 'number' && typeof e.stage === 'string',
    );
  } catch {
    return [];
  }
}

/** Adds a step to the save log. Never throws: diagnostics must not break a save. */
export async function logSaveEvent(stage: string): Promise<void> {
  try {
    await native?.logSaveEvent?.(stage);
  } catch {
    // ignore
  }
}

/** The queue could not be applied: widgets whose entry is still queued say to open Budget. Never throws. */
export async function markStalled(): Promise<void> {
  try {
    await native?.markStalled?.();
  } catch {
    // ignore
  }
}
