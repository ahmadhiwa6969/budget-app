import { useEffect, useRef } from 'react';
import { AppState } from 'react-native';
import type { Repository } from '../../data/repository';
import type { Services } from '../../data/services';
import type { Db } from '../../data/sqliteRepository';
import type { SyncStatus } from '../../data/sync/syncEngine';
import type { CurrencyCode } from '../../domain/currency';
import { clearAll, widgetsAvailable } from '../../platform/widgets';
import { runWidgetSave } from './headless';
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
      runWidgetSave().catch((e) => {
        warn('could not apply widget entries')(e);
        publish(); // the widgets still get a snapshot
      });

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
