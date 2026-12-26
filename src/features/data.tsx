import type { SupabaseClient } from '@supabase/supabase-js';
import React, { createContext, useCallback, useContext, useEffect, useMemo, useRef, useState } from 'react';
import { AppState } from 'react-native';
import { createMemoryRepository } from '../data/memoryRepository';
import { createRateServices } from '../data/rateServices';
import { type DraftStore, draftStore } from '../data/draftStore';
import { createReceiptQueue } from '../data/receiptQueue';
import { supabaseReceipts } from '../data/receiptRemote';
import type { ReceiptStore } from '../data/receiptStore';
import { createWebReceipts } from '../data/receiptsWeb';
import type { Repository, TableName } from '../data/repository';
import { createServices, type Services } from '../data/services';
import { clearSettings, createSqliteRepository, type Db, getSetting, setSetting } from '../data/sqliteRepository';
import { createSupabaseRepository } from '../data/supabaseRepository';
import { backfillLooksAfterFirstSync } from '../data/sync/lookBackfill';
import { createSyncEngine, isNetworkError, supabaseRemote, type SyncStatus } from '../data/sync/syncEngine';
import type { CurrencyCode } from '../domain/currency';
import { computeBudget, type MonthView } from '../domain/budget';
import { rateGetter } from '../domain/rates';
import type { Account, Assignment, Category, RateEntry, Subtransaction, Transaction } from '../domain/types';
import { type TipStore, TipStoreProvider } from '../ui/components';
import { widgetsAvailable } from '../platform/widgets';
import { holdPhotoSweeps } from '../platform/pickPhoto';
import { allowDeciding, drainCaptures } from './capture/drain';
import { readsApps, reconnectCapture } from './capture/reconnect';
import { autoEnterSafely, runAfterFirstSyncRun, runAfterNextSyncRun } from './schedules/autoEnter';
import type { RestoreDeps } from './restore/restore';
import { openReceiptFiles } from '../platform/receiptFiles';
import { documentsFolder } from '../platform/restoreCopies';
import { openDraft, watchDraftPhotos } from './transactions/draftPhotos';
import { endUndo } from './undo/undoOffer';
import { WidgetBridge } from './widgets/WidgetBridge';
import { FAKE_REPO } from './fakeRepo';
import { KEY_DISCOVERED, useSession, useSessionInternals } from './session';

export type RepoFactory = (ctx: { budgetId: string; db: Db | null; client: SupabaseClient | null }) => Repository;

/** SQLite on the device, Supabase on web; in memory in the test-only fake-repo web build. */
export const defaultRepoFactory: RepoFactory = ({ budgetId, db, client }) => {
  if (FAKE_REPO) return createMemoryRepository(budgetId);
  if (db) return createSqliteRepository(db, budgetId);
  if (client) return createSupabaseRepository(client, budgetId);
  throw new Error('No data store: neither a device database nor a Supabase client is available.');
};

type RateServices = ReturnType<typeof createRateServices>;

/** Live rates are re-checked this often while the app is open (refreshRates also throttles to hourly). */
const RATE_REFRESH_MS = 3_600_000;
/** Web only: how often an open, visible tab re-reads data other devices may have written. */
const WEB_REFETCH_MS = 60_000;
/** Synced device, back in the foreground: auto-enter runs anyway if no sync run starts within this. */
const RESUME_SYNC_WAIT_MS = 10_000;
/** A restore waits this long for new rates, which it can do without: the request for them has no time limit of its own. */
const SETTLE_RATES_MS = 8_000;
/** A sign-out waits this long for the photos that aren't uploaded, and then says how many there are. */
const SEND_PHOTOS_MS = 20_000;
type Loaded = { repo: Repository; services: Services; rateServices: RateServices; getRate: (c: CurrencyCode) => number };
type SyncState = { enabled: boolean; status: SyncStatus; lastSyncedAt: string | null; syncNow(): Promise<unknown> };

/**
 * Enters the due scheduled rows, then the captured payments, so that a message about a scheduled payment finds its row.
 * Call it only when the ledger is up to date: once the session's first sync run has ended, or on a device without sync.
 */
async function enterWaiting(
  { repo, services, db, budgetId }: { repo: Repository; services: Services; db: Db | null; budgetId: string | null },
  isCurrent: () => boolean,
): Promise<void> {
  await autoEnterSafely(services);
  if (!db || !budgetId || !isCurrent()) return;
  allowDeciding(repo, true);
  await drainCaptures({ repo, services, db, budgetId });
}

/**
 * First download of a budget this device found remotely. 'checking' until we know whether one is
 * needed; 'done' means the budget's data may be read (also the value everywhere sync is not used).
 */
export type InitialSync = 'checking' | 'downloading' | 'failed' | 'done';
const InitialSyncCtx = createContext<{ state: InitialSync; retry(): void }>({ state: 'done', retry: () => {} });

const IDLE_SYNC: SyncState = { enabled: false, status: 'idle', lastSyncedAt: null, syncNow: async () => undefined };

const DataCtx = createContext<Loaded | null>(null);
const SyncCtx = createContext<SyncState>(IDLE_SYNC);

/** ready: data hooks may be used. error: loading the budget failed; retry() loads it again. */
export type DataStatus = { ready: boolean; error: string | null; retry(): void };
const CheckCapturesCtx = createContext<() => void>(() => {});
const SettleCtx = createContext<() => Promise<void>>(async () => {});
const DraftCtx = createContext<DraftStore | null>(null);
const ReceiptsCtx = createContext<ReceiptStore | null>(null);
const StatusCtx = createContext<DataStatus>({ ready: false, error: null, retry: () => {} });

/**
 * Provides the repository, services, rate services, sync status and tip store for the
 * signed-in budget. Children always render; data hooks need useDataReady() to be true.
 */
export function DataProvider({ children, repoFactory }: { children: React.ReactNode; repoFactory?: RepoFactory }) {
  const { user, budgetId } = useSession();
  const { native, db, client, bindSync } = useSessionInternals();
  const factory = useRef(repoFactory ?? defaultRepoFactory).current;
  const userId = user?.id ?? null;

  const repo = useMemo(
    () => (userId && budgetId ? factory({ budgetId, db, client }) : null),
    [factory, userId, budgetId, db, client],
  );
  const receipts = useMemo(() => {
    if (!repo || !budgetId || !userId) return null;
    const remote = client ? supabaseReceipts(client, budgetId, userId) : null;
    if (native && db) return createReceiptQueue({ db, repo, budgetId, openFiles: openReceiptFiles(budgetId), remote });
    return createWebReceipts({ repo, remote });
  }, [repo, budgetId, userId, client, native, db]);
  // The unfinished payment. With an account the database is open before the budget is known, or an expired login keeps it unknown:
  // until then what an earlier run left is neither judged nor deleted.
  const drafts = useMemo(() => (native && db ? draftStore(db) : null), [native, db]);
  useEffect(() => {
    if (!drafts) return;
    holdPhotoSweeps();
    const off = watchDraftPhotos(drafts);
    const appState = AppState.addEventListener('change', (s) => {
      if (s === 'active') void drafts.tidy();
    });
    return () => {
      off();
      appState?.remove();
    };
  }, [drafts]);
  useEffect(() => {
    if (drafts && budgetId) void openDraft(drafts, budgetId);
  }, [drafts, budgetId]);
  useEffect(() => {
    if (!receipts) return;
    receipts.start();
    // Without sync no run of it ends: once, to clean up.
    if (!client) void receipts.run();
    return () => void receipts.stop();
  }, [receipts, client]);

  // A deletion can be undone only while its budget is open.
  useEffect(() => endUndo, [repo]);

  const [loaded, setLoaded] = useState<Loaded | null>(null);
  const [loadError, setLoadError] = useState<{ repo: Repository; message: string } | null>(null);
  const [attempt, setAttempt] = useState(0);
  const retry = useCallback(() => setAttempt((n) => n + 1), []);
  // Same condition as the sync effect below: this device syncs its SQLite copy with Supabase.
  const syncOn = !!repo && native && !!db && !!client && !!budgetId;
  // Auto-entering due scheduled rows: the loaded services (set by the load effect) and, on a synced
  // device, the repo whose first sync run of this session has ended (set by the sync effect).
  const autoEnterServices = useRef<{ repo: Repository; services: Services } | null>(null);
  const firstSyncEnded = useRef<Repository | null>(null);
  // Synced device: waits for the engine's next sync run to end (set by the sync effect).
  const afterNextSync = useRef<{ repo: Repository; wait(fn: () => void): () => void } | null>(null);
  // Looks for captured messages now (set by the load effect).
  const checkCaptures = useRef<{ repo: Repository; run(): void } | null>(null);
  // Runs the app's own writers and waits for them (set by the load effect).
  const settleWriters = useRef<{ repo: Repository; run(): Promise<void> } | null>(null);
  useEffect(() => {
    setLoaded(null);
    setLoadError(null);
    if (!repo) return;
    let alive = true;
    const rates = { current: [] as RateEntry[] };
    const reloadRates = async () => {
      const rows = await repo.list<RateEntry>('rates');
      if (alive) rates.current = rows;
    };
    const rateServices = createRateServices(repo);

    // Refresh live rates (which also revalues foreign balances, so the Accounts total and the Plan
    // agree) on load, whenever the app returns to the foreground, and hourly while it stays open.
    // refreshRates throttles its own fetch to hourly; being offline is expected and silent.
    // Revaluation needs the seeded system categories, so a brand-new budget waits for onboarding.
    let seeded = false;
    let running: Promise<void> | null = null;
    let loadedServices: Services | null = null;
    // Due scheduled rows and captured payments: on load (web, unsynced device) or once the first sync run ended (synced
    // device), and again on every return to the foreground. autoEnterSafely shares a run in flight.
    const autoEnter = () => {
      if (alive && loadedServices && (!syncOn || firstSyncEnded.current === repo))
        void enterWaiting({ repo, services: loadedServices, db, budgetId }, () => alive);
    };
    // A captured payment that failed for want of an exchange rate is decided again once there is one. Until
    // enterWaiting has allowed deciding, this only stores messages.
    const retryCaptured = () => {
      if (alive && loadedServices && db && budgetId) void drainCaptures({ repo, services: loadedServices, db, budgetId });
    };
    // Back in the foreground. A synced device first lets the sync run the resume starts pull what
    // other devices did meanwhile (bounded, in case no run starts); before the session's first run
    // has ended, that run's own callback does it.
    let resumeWait: (() => void) | null = null;
    const autoEnterOnResume = () => {
      if (!syncOn) return autoEnter();
      const waiter = afterNextSync.current;
      if (firstSyncEnded.current !== repo || waiter?.repo !== repo) return;
      resumeWait?.();
      resumeWait = waiter.wait(() => {
        resumeWait = null;
        autoEnter();
      });
    };
    // While the app is open: after each sync run, and when Plan or Captured gets focus. Runs that meet share one. A
    // resume that still waits for its sync run does this itself, with what other devices did.
    checkCaptures.current = {
      repo,
      run: () => {
        if (resumeWait) return;
        void readsApps(db).then((isOn) => {
          if (!isOn || resumeWait) return;
          if (syncOn && firstSyncEnded.current !== repo) retryCaptured();
          else autoEnter();
        });
      },
    };
    const refreshRates = async () => {
      if (!seeded) {
        const fx = await repo.list<Category>('categories', { systemKey: 'fx_rate_change' });
        if (!alive || fx.length === 0) return;
        seeded = true;
      }
      await rateServices.refreshRates();
    };
    const refresh = () => {
      if (running || !alive) return;
      running = refreshRates()
        .catch((e) => {
          if (alive && !isNetworkError(e)) console.warn('Rate refresh failed:', e);
        })
        .finally(() => {
          running = null;
        });
    };

    // Before a restore reads the budget, and after it: all that this app writes by itself, done and waited for. Rates come
    // first, since a payment may wait for one.
    settleWriters.current = {
      repo,
      async run() {
        refresh();
        let timer: ReturnType<typeof setTimeout> | undefined;
        await Promise.race([running, new Promise<void>((done) => (timer = setTimeout(done, SETTLE_RATES_MS)))]);
        clearTimeout(timer);
        if (!alive || !loadedServices || (syncOn && firstSyncEnded.current !== repo)) return;
        await enterWaiting({ repo, services: loadedServices, db, budgetId }, () => alive).catch(() => undefined);
      },
    };

    const unsub = repo.onChange((t) => {
      if (t === 'rates') reloadRates().then(retryCaptured).catch((e) => console.warn('Could not reload rates:', e));
      if (t === 'categories' && !seeded) refresh();
    });
    const appState = AppState.addEventListener('change', (s) => {
      if (s !== 'active') return;
      refresh();
      void reconnectCapture(db);
      autoEnterOnResume();
      repo.refresh?.(); // web: pick up what other devices wrote while the tab was hidden
    });
    const hourly = setInterval(refresh, RATE_REFRESH_MS);
    // Web: nothing pushes other devices' writes here, so re-read every minute while visible.
    const poll = repo.refresh
      ? setInterval(() => {
          if (AppState.currentState !== 'background') repo.refresh?.();
        }, WEB_REFETCH_MS)
      : null;
    const onFocus = () => repo.refresh?.();
    const win: any = typeof window !== 'undefined' ? window : null;
    const listenFocus = !!repo.refresh && typeof win?.addEventListener === 'function';
    if (listenFocus) win.addEventListener('focus', onFocus);

    // Services are exposed only with the rates loaded; a failure surfaces through useDataStatus().
    reloadRates().then(
      () => {
        if (!alive) return;
        const getRate = rateGetter(rates);
        const services = createServices(repo, getRate);
        setLoaded({ repo, services, rateServices, getRate });
        loadedServices = services;
        autoEnterServices.current = { repo, services };
        autoEnter();
        void reconnectCapture(db);
        // A budget seeded only part-way (earlier versions on the web could) gets its system categories back.
        services
          .repairSystemCategories()
          .catch((e) => {
            if (alive && !isNetworkError(e)) console.warn('Could not repair system categories:', e);
          })
          // Synced device: the look backfill waits for the first successful sync (see the sync effect).
          .then(() => (syncOn ? 0 : services.fillMissingLooks()))
          .catch((e) => {
            if (alive && !isNetworkError(e)) console.warn('Could not fill category looks:', e);
          })
          .finally(refresh);
      },
      (e) => {
        if (alive) setLoadError({ repo, message: e instanceof Error ? e.message : String(e) });
      },
    );
    return () => {
      alive = false;
      resumeWait?.();
      if (autoEnterServices.current?.repo === repo) autoEnterServices.current = null;
      if (checkCaptures.current?.repo === repo) checkCaptures.current = null;
      if (settleWriters.current?.repo === repo) settleWriters.current = null;
      unsub();
      appState?.remove();
      clearInterval(hourly);
      if (poll) clearInterval(poll);
      if (listenFocus) win.removeEventListener('focus', onFocus);
    };
  }, [repo, attempt, syncOn]);

  // Sync: device build only, when signed in to Supabase with a budget.
  const [sync, setSync] = useState<SyncState>(IDLE_SYNC);
  const [initial, setInitial] = useState<{ repo: Repository; state: InitialSync } | null>(null);
  const initialRetry = useRef<() => void>(() => {});
  useEffect(() => {
    if (!repo || !native || !db || !client || !budgetId || !receipts) return;
    let alive = true;
    const engine = createSyncEngine({ db, repo, remote: supabaseRemote(client, budgetId), budgetId, appState: AppState });
    const syncNow = () => engine.syncNow();
    const unbind = bindSync({
      syncNow,
      start() {
        engine.start();
        receipts.start();
      },
      async sendPhotos() {
        let timer: ReturnType<typeof setTimeout> | undefined;
        await Promise.race([receipts.run({ isUrgent: true }), new Promise<void>((done) => (timer = setTimeout(done, SEND_PHOTOS_MS)))]);
        clearTimeout(timer);
      },
      async stop() {
        engine.stop();
        await receipts.stop();
        // While a run is in flight syncNow() returns it: wait so the DB is not closed under it.
        if (engine.status === 'syncing') await engine.syncNow().catch(() => undefined);
      },
    });
    const unsub = engine.status$.subscribe((status) =>
      setSync({ enabled: true, status, lastSyncedAt: engine.lastSyncedAt, syncNow }),
    );
    // Default category looks, once this session's first sync has pulled what other clients wrote.
    const noRate = (c: CurrencyCode): number => {
      throw new Error(`No rate for ${c}`);
    };
    const offLooks = backfillLooksAfterFirstSync(engine, () =>
      createServices(repo, noRate)
        .fillMissingLooks()
        .catch((e) => {
          if (alive && !isNetworkError(e)) console.warn('Could not fill category looks:', e);
        }),
    );
    // Messages that came in meanwhile, after each later run; the first one is for the callback below.
    let isSyncing = false;
    const offCaptures = engine.status$.subscribe((status) => {
      const hasEnded = isSyncing && status !== 'syncing';
      isSyncing = status === 'syncing';
      if (hasEnded && firstSyncEnded.current === repo && checkCaptures.current?.repo === repo) checkCaptures.current.run();
    });
    // The photos follow the rows, after each run that reached the server.
    let before: SyncStatus = 'idle';
    let wasOffline = false;
    const offPhotos = engine.status$.subscribe((status) => {
      if (before === 'syncing' && (status === 'idle' || status === 'error')) {
        void receipts.run({ isFresh: status === 'idle', isUrgent: wasOffline });
        wasOffline = false;
      } else if (status === 'offline') wasOffline = true;
      before = status;
    });
    // Due scheduled rows wait for this session's first sync run to end (see autoEnter in the load effect).
    const offAutoEnter = runAfterFirstSyncRun(engine, () => {
      if (!alive) return;
      firstSyncEnded.current = repo;
      const loaded = autoEnterServices.current;
      if (loaded?.repo === repo) void enterWaiting({ ...loaded, db, budgetId }, () => alive);
    });
    afterNextSync.current = { repo, wait: (fn) => runAfterNextSyncRun(engine, fn, RESUME_SYNC_WAIT_MS) };
    engine.start();

    // A budget found through budget_members is empty here until the first sync has pulled it:
    // hold the app (and the onboarding guard) until then.
    const download = async () => {
      setInitial({ repo, state: 'downloading' });
      const r = await engine.syncNow().catch(() => null);
      if (!alive) return;
      if (r?.status === 'idle') {
        await setSetting(db, KEY_DISCOVERED, '0');
        if (alive) setInitial({ repo, state: 'done' });
      } else setInitial({ repo, state: 'failed' });
    };
    initialRetry.current = () => void download();
    getSetting(db, KEY_DISCOVERED).then(
      (v) => alive && (v === '1' ? void download() : setInitial({ repo, state: 'done' })),
      () => alive && setInitial({ repo, state: 'done' }),
    );
    return () => {
      alive = false;
      unsub();
      offLooks();
      offCaptures();
      offPhotos();
      offAutoEnter();
      if (firstSyncEnded.current === repo) firstSyncEnded.current = null;
      allowDeciding(repo, false);
      if (afterNextSync.current?.repo === repo) afterNextSync.current = null;
      unbind();
      engine.stop();
      setSync(IDLE_SYNC);
    };
  }, [repo, receipts, native, db, client, budgetId, bindSync]);

  const initialSync = useMemo(() => {
    const needs = !!repo && native && !!db && !!client;
    const state: InitialSync = !needs ? 'done' : initial?.repo === repo ? initial.state : 'checking';
    return { state, retry: () => initialRetry.current() };
  }, [repo, native, db, client, initial]);

  const tipStore = useMemo(() => (db ? settingsTipStore(db) : webTipStore), [db]);

  const checkCapturesNow = useCallback(() => checkCaptures.current?.run(), []);
  const settleNow = useCallback(async () => settleWriters.current?.run(), []);

  const status = useMemo<DataStatus>(() => {
    const ready = loaded !== null && loaded.repo === repo;
    const error = !ready && loadError?.repo === repo ? loadError.message : null;
    return { ready, error, retry };
  }, [loaded, loadError, repo, retry]);

  return (
    <DataCtx.Provider value={status.ready ? loaded : null}>
      <StatusCtx.Provider value={status}>
        <SyncCtx.Provider value={sync}>
          <InitialSyncCtx.Provider value={initialSync}>
            <TipStoreProvider store={tipStore}>
              <CheckCapturesCtx.Provider value={checkCapturesNow}>
                <SettleCtx.Provider value={settleNow}>
                  <ReceiptsCtx.Provider value={receipts}>
                    <DraftCtx.Provider value={budgetId ? drafts : null}>{children}</DraftCtx.Provider>
                  </ReceiptsCtx.Provider>
                </SettleCtx.Provider>
              </CheckCapturesCtx.Provider>
              {status.ready && loaded && budgetId && widgetsAvailable ? (
                <WidgetBridge
                  repo={loaded.repo}
                  services={loaded.services}
                  getRate={loaded.getRate}
                  budgetId={budgetId}
                  db={db}
                  syncStatus={sync.status}
                />
              ) : null}
            </TipStoreProvider>
          </InitialSyncCtx.Provider>
        </SyncCtx.Provider>
      </StatusCtx.Provider>
    </DataCtx.Provider>
  );
}

function settingsTipStore(db: Db): TipStore {
  return {
    get: (k) => getSetting(db, k),
    set: (k, v) => setSetting(db, k, v),
    clear: (prefix) => clearSettings(db, prefix),
  };
}

const webTipStore: TipStore = {
  async get(k) {
    return typeof localStorage === 'undefined' ? null : localStorage.getItem(`budget:${k}`);
  },
  async set(k, v) {
    if (typeof localStorage !== 'undefined') localStorage.setItem(`budget:${k}`, v);
  },
  async clear(prefix) {
    if (typeof localStorage === 'undefined') return;
    const keys = Object.keys(localStorage).filter((k) => k.startsWith(`budget:${prefix}`));
    for (const k of keys) localStorage.removeItem(k);
  },
};

// ---------------------------------------------------------------- hooks

function useLoaded(): Loaded {
  const d = useContext(DataCtx);
  if (!d) throw new Error('Budget data is not loaded yet (check useDataReady() first).');
  return d;
}

/** True once the budget's repository, rates and services are available. */
export function useDataReady(): boolean {
  return useContext(DataCtx) !== null;
}

export function useDataStatus(): DataStatus {
  return useContext(StatusCtx);
}

/** Looks for captured messages now, for a screen that shows them. Does nothing where no app is read. */
export function useCheckCaptures(): () => void {
  return useContext(CheckCapturesCtx);
}

/** What `prepareRestore` needs; null where restore doesn't work, which is the web. */
export function useRestoreDeps(): RestoreDeps | null {
  const { budgetId } = useSession();
  const { native, db, client } = useSessionInternals();
  const { syncNow } = useContext(SyncCtx);
  const settle = useContext(SettleCtx);
  return useMemo(
    // `enabled` is not taken from SyncCtx: it is false there until the engine runs, and a restore must not skip the sync.
    () => (native && db && budgetId ? { db, budgetId, sync: { enabled: !!client, syncNow }, settle, folder: documentsFolder } : null),
    [native, db, client, budgetId, syncNow, settle],
  );
}

export function useRepo(): Repository {
  return useLoaded().repo;
}

/** The photos of receipts; screens use the hooks in receipts/useReceipts.ts. */
export function useReceiptStore(): ReceiptStore {
  const store = useContext(ReceiptsCtx);
  if (!store) throw new Error('Budget data is not loaded yet (check useDataReady() first).');
  return store;
}

/** Where an unfinished payment is kept; null on the web, where closing the tab is a choice. */
export function useDraftStore(): DraftStore | null {
  return useContext(DraftCtx);
}

export function useServices(): Services {
  return useLoaded().services;
}

export function useRateServices(): RateServices {
  return useLoaded().rateServices;
}

/**
 * Whether the signed-in budget has been seeded (has its Ready to Assign category); null while that
 * is unknown (no budget yet, loading, a failed load, or the first download of a remote budget). Drives the onboarding guard.
 */
export function useInitialSync() {
  return useContext(InitialSyncCtx);
}

export function useBudgetSeeded(): boolean | null {
  const downloaded = useContext(InitialSyncCtx).state === 'done';
  const repo = useContext(DataCtx)?.repo ?? null;
  const [state, setState] = useState<{ repo: Repository; seeded: boolean } | null>(null);
  useEffect(() => {
    if (!repo) return;
    let alive = true;
    const check = () =>
      repo.list<Category>('categories', { systemKey: 'rta' }).then(
        (rows) => alive && setState({ repo, seeded: rows.length > 0 }),
        () => undefined,
      );
    const unsub = repo.onChange((t) => t === 'categories' && void check());
    void check();
    return () => {
      alive = false;
      unsub();
    };
  }, [repo, downloaded]);
  return downloaded && repo && state?.repo === repo ? state.seeded : null;
}

export function useSyncStatus(): SyncState {
  return useContext(SyncCtx);
}

export const BUDGET_TABLES: TableName[] = [
  'accounts',
  'categories',
  'scheduled_transactions',
  'transactions',
  'subtransactions',
  'assignments',
];

/**
 * The month's budget view; null while loading. Recomputes after writes (bursts coalesced).
 * If the first load fails the hook throws during render, so the nearest route ErrorBoundary shows it
 * (app/(tabs)/_layout.tsx exports one); its retry remounts the screen, which loads again. When a later one fails,
 * what was read last stays until the next one, for that screen may hold what the owner is typing.
 */
export function useBudget(month: string): MonthView | null {
  return useBudgetWithRows(month).view;
}

/**
 * useBudget plus the transactions it was computed from, so a screen can use them without reading the
 * table again. They cover every month, so they stay while another month's view loads; null until first loaded.
 */
export function useBudgetWithRows(month: string): { view: MonthView | null; transactions: Transaction[] | null } {
  const { error, view, transactions } = useBudgetOrRetry(month);
  if (error) throw error;
  return { view, transactions };
}

/** useBudgetWithRows for a form, which must not give way to an error screen: `error` is set while nothing could be read yet. */
export function useBudgetOrRetry(month: string): {
  view: MonthView | null;
  transactions: Transaction[] | null;
  error: Error | null;
  retry(): void;
} {
  const repo = useRepo();
  const [loaded, setLoaded] = useState<{ repo: Repository; view: MonthView; transactions: Transaction[] } | null>(null);
  const [error, setError] = useState<Error | null>(null);
  const lastRead = useRef<{ repo: Repository; rows: Parameters<typeof computeBudget>[0] } | null>(null);
  const [attempt, setAttempt] = useState(0);
  const retry = useCallback(() => setAttempt((n) => n + 1), []);

  useEffect(() => {
    let alive = true;
    let seq = 0;
    let queued = false;
    const load = async () => {
      const mine = ++seq;
      const [accounts, categories, transactions, subtransactions, assignments] = await Promise.all([
        repo.list<Account>('accounts'),
        repo.list<Category>('categories'),
        repo.list<Transaction>('transactions'),
        repo.list<Subtransaction>('subtransactions'),
        repo.list<Assignment>('assignments'),
      ]);
      if (!alive || mine !== seq) return;
      const rows = { accounts, categories, transactions, subtransactions, assignments };
      lastRead.current = { repo, rows };
      setError(null);
      setLoaded({ repo, view: computeBudget(rows, month), transactions });
    };
    const run = () =>
      load().catch((e) => {
        if (!alive) return;
        const last = lastRead.current;
        if (last?.repo === repo) {
          console.warn('Could not read the budget again:', e);
          // Another month than the one that was read last: it is in the same rows.
          setLoaded((now) =>
            now?.repo === repo && now.view.month === month ? now : { repo, view: computeBudget(last.rows, month), transactions: last.rows.transactions },
          );
        } else setError(e instanceof Error ? e : new Error(String(e)));
      });
    const unsub = repo.onChange((t) => {
      if (!BUDGET_TABLES.includes(t) || queued) return;
      queued = true;
      queueMicrotask(() => {
        queued = false;
        if (alive) run();
      });
    });
    run();
    return () => {
      alive = false;
      unsub();
    };
  }, [repo, month, attempt]);

  return {
    view: loaded?.view.month === month ? loaded.view : null,
    transactions: loaded?.repo === repo ? loaded.transactions : null,
    error,
    retry,
  };
}
