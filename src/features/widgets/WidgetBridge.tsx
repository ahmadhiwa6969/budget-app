import { router, type Href } from 'expo-router';
import { useEffect, useRef } from 'react';
import { Alert, AppState } from 'react-native';
import type { Repository } from '../../data/repository';
import type { Services } from '../../data/services';
import type { Db } from '../../data/sqliteRepository';
import type { SyncStatus } from '../../data/sync/syncEngine';
import type { CurrencyCode } from '../../domain/currency';
import { widgetsAvailable } from '../../platform/widgets';
import type { LoanKind } from '../transactions/loan';
import type { AddMode } from '../transactions/parts';
import type { WidgetEntryKind } from './entries';
import { runWidgetSave, type FailedWidgetEntry } from './headless';
import { registerLiveTarget } from './liveTarget';
import { publishSnapshot } from './publish';

const DEBOUNCE_MS = 500;

export type WidgetBridgeProps = {
  repo: Repository;
  services: Services;
  budgetId: string;
  getRate: (c: CurrencyCode) => number;
  db: Db | null;
  syncStatus: SyncStatus;
};

const warn = (what: string) => (e: unknown) => console.warn(`Widgets: ${what}:`, e);

/** The Add screen's params for a widget entry kind (as the widget's "Couldn't save — tap to open" link). */
const ADD_MODE: Record<WidgetEntryKind, { mode: AddMode; loan?: LoanKind }> = {
  expense: { mode: 'expense' },
  income: { mode: 'income' },
  transfer: { mode: 'transfer' },
  lent: { mode: 'loan', loan: 'lent' },
  repaid: { mode: 'loan', loan: 'repaid' },
  borrowed: { mode: 'loan', loan: 'borrowed' },
  paidBack: { mode: 'loan', loan: 'paidBack' },
};

/** Tells the user about a widget entry this app's drain could not save, so the amount is not lost silently. */
function showFailed({ entry, amountText, error }: FailedWidgetEntry) {
  Alert.alert("A widget entry wasn't saved", `${amountText}: ${error}`, [
    { text: 'Dismiss', style: 'cancel' },
    {
      text: 'Add it now',
      onPress: () => router.push({ pathname: '/add', params: { ...ADD_MODE[entry.kind], accountId: entry.accountId } } as Href),
    },
  ]);
}

/** Keeps the home-screen widgets in step with the open budget. Renders nothing; native only. */
export function WidgetBridge(props: WidgetBridgeProps) {
  if (!widgetsAvailable) return null;
  return <Active {...props} />;
}

function Active({ repo, services, budgetId, getRate, db, syncStatus }: WidgetBridgeProps) {
  // The live target and the three triggers that need the repository: mount, repo changes, foreground.
  useEffect(() => {
    registerLiveTarget({ repo, services, budgetId, getRate, db });
    let alive = true;
    let timer: ReturnType<typeof setTimeout> | null = null;
    const publish = () => {
      if (alive) publishSnapshot(repo, budgetId, db).catch(warn('could not publish the snapshot'));
    };
    const drain = () =>
      runWidgetSave().then(
        (failed) => failed.forEach(showFailed),
        (e) => {
          warn('could not apply widget entries')(e);
          publish(); // the widgets still get a snapshot
        },
      );

    void drain(); // applies what the widgets queued, then publishes (the mount snapshot)
    const unsub = repo.onChange(() => {
      if (timer) clearTimeout(timer);
      timer = setTimeout(() => {
        timer = null;
        publish();
      }, DEBOUNCE_MS);
    });
    const appState = AppState.addEventListener('change', (s) => s === 'active' && void drain());
    return () => {
      alive = false;
      if (timer) clearTimeout(timer);
      unsub();
      appState?.remove();
      registerLiveTarget(null);
    };
  }, [repo, services, budgetId, getRate, db]);

  // A sync that ends brings other devices' changes: publish when status returns to idle.
  const prev = useRef(syncStatus);
  useEffect(() => {
    const was = prev.current;
    prev.current = syncStatus;
    if (was !== 'idle' && syncStatus === 'idle')
      publishSnapshot(repo, budgetId, db).catch(warn('could not publish the snapshot'));
  }, [syncStatus, repo, budgetId, db]);

  return null;
}
