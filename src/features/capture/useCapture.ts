import { useFocusEffect } from 'expo-router';
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { AppState } from 'react-native';
import { type CaptureStore, captureStore } from '../../data/captureStore';
import type { Db } from '../../data/sqliteRepository';
import type { CaptureApp, CaptureContext, CaptureItem, CaptureRule } from '../../domain/capture/types';
import { type CaptureStatus, captureStatus, type LauncherApp } from '../../platform/notificationCapture';
import { useCheckCaptures, useRepo, useServices } from '../data';
import { useSession, useSessionInternals } from '../session';
import { type QuickAddData, useQuickAddData } from '../transactions/useQuickAddDefaults';
import type { CaptureTarget } from './transaction';

export type { CaptureTarget } from './transaction';

/** The open budget for the capture actions; null without a device database, as on the web. */
export function useCaptureTarget(): CaptureTarget | null {
  const repo = useRepo();
  const services = useServices();
  const { budgetId } = useSession();
  const { db } = useSessionInternals();
  return useMemo(() => (db && budgetId ? { repo, services, db, budgetId } : null), [repo, services, db, budgetId]);
}

/**
 * Something that capture keeps on this phone, read again after each change. `data` is null until it is known and `empty`
 * without a device database. When a read fails, `data` stays what it was, or `empty`. `read` and `empty` must not change.
 */
function useStored<T>(read: (store: CaptureStore) => Promise<T>, empty: T): { data: T | null; isFailed: boolean } {
  const { db } = useSessionInternals();
  const [loaded, setLoaded] = useState<{ db: Db; data: T; isFailed: boolean } | null>(null);
  useEffect(() => {
    if (!db) return;
    const store = captureStore(db);
    let isAlive = true;
    let seq = 0;
    const load = () => {
      const mine = ++seq;
      read(store).then(
        (data) => isAlive && mine === seq && setLoaded({ db, data, isFailed: false }),
        () => {
          console.warn('Captured payments could not be read.');
          if (isAlive && mine === seq) setLoaded((was) => ({ db, data: was?.db === db ? was.data : empty, isFailed: true }));
        },
      );
    };
    const unsubscribe = store.onChange(load);
    load();
    return () => {
      isAlive = false;
      unsubscribe();
    };
  }, [db, read, empty]);
  if (!db) return { data: empty, isFailed: false };
  return loaded?.db === db ? loaded : { data: null, isFailed: false };
}

const NO_ITEMS: CaptureItem[] = [];
const readItems = (store: CaptureStore) => store.items();

/** Looks for new messages whenever the screen gets focus. */
export function useCheckOnFocus(): void {
  useFocusEffect(useCheckCaptures());
}

/** The captured messages, oldest first; [] without a device database and until they are read. */
export const useCaptureItems = (): CaptureItem[] => useStored(readItems, NO_ITEMS).data ?? NO_ITEMS;

type CaptureStored = Pick<CaptureContext, 'apps' | 'rules' | 'damagedRules' | 'names' | 'items'>;
const NOTHING_STORED: CaptureStored = { apps: [], rules: [], damagedRules: [], names: [], items: NO_ITEMS };
const readAll = async (store: CaptureStore): Promise<CaptureStored> => ({
  apps: await store.apps(),
  // Before the rules: one that is taught again meanwhile must not be missing from both.
  damagedRules: await store.damagedRules(),
  rules: await store.rules(),
  names: await store.names(),
  items: await store.items(),
});

/**
 * Everything that a message is judged by, with the rows that the screens show; null until loaded. `isFailed` = the
 * messages could not be read, so what is missing here may still be on the phone.
 */
export function useCaptureContext(): { ctx: (QuickAddData & CaptureContext) | null; isFailed: boolean } {
  const budget = useQuickAddData();
  const { data: stored, isFailed } = useStored(readAll, NOTHING_STORED);
  const ctx = useMemo(() => (budget && stored ? { ...budget, ...stored } : null), [budget, stored]);
  return { ctx, isFailed };
}

/** What the phone and the budget say about capture, read together. */
export type CaptureSetup = {
  status: CaptureStatus;
  apps: CaptureApp[];
  rules: CaptureRule[];
  /** The budget's own tables still hold something: without `status.enabled`, a turn-off did not finish. */
  hasStored: boolean;
};

async function readSetup(db: Db | null): Promise<CaptureSetup> {
  const status = await captureStatus();
  if (!db) return { status, apps: [], rules: [], hasStored: false };
  const store = captureStore(db);
  const [apps, rules, damaged, names, items] = [
    await store.apps(), await store.rules(), await store.damagedRules(), await store.names(), await store.items(),
  ];
  return { status, apps, rules, hasStored: [apps, rules, damaged, names, items].some((list) => list.length > 0) };
}

/** How often to ask the phone again while the page is open. The listener runs on its own and tells the app nothing. */
const POLL_MS = 2_000;

/**
 * The setup, read again whenever it may have changed: on focus, on the return from Android's settings, after a change of
 * the stored data, and every two seconds while capture is on. null = not known yet; 'unknown' = could not be read.
 */
export function useCaptureSetup(): { setup: CaptureSetup | 'unknown' | null; refresh(): Promise<void> } {
  const { db } = useSessionInternals();
  const [setup, setSetup] = useState<CaptureSetup | 'unknown' | null>(null);
  const seq = useRef(0);
  const refresh = useCallback(async () => {
    const mine = ++seq.current;
    const next = await readSetup(db).catch(() => 'unknown' as const);
    if (mine === seq.current) setSetup(next);
  }, [db]);

  useFocusEffect(
    useCallback(() => {
      void refresh();
      const appState = AppState.addEventListener('change', (s) => {
        if (s === 'active') void refresh();
      });
      const unsubscribe = db ? captureStore(db).onChange(() => void refresh()) : null;
      return () => {
        seq.current++;
        appState.remove();
        unsubscribe?.();
      };
    }, [db, refresh]),
  );

  const isOn = setup !== null && setup !== 'unknown' && setup.status.unsupported === null && setup.status.enabled;
  useFocusEffect(
    useCallback(() => {
      if (!isOn) return;
      const look = async () => {
        if (AppState.currentState === 'background') return;
        const asked = seq.current;
        const status = await captureStatus().catch(() => null);
        if (!status || asked !== seq.current) return;
        setSetup((was) => (was === null || was === 'unknown' || JSON.stringify(was.status) === JSON.stringify(status) ? was : { ...was, status }));
      };
      const poll = setInterval(() => void look(), POLL_MS);
      return () => clearInterval(poll);
    }, [isOn]),
  );
  return { setup, refresh };
}

/** From third-party pages, so they only sort the picker (spec Ruling 6). */
const PAYMENT_PACKAGES = ['com.firstiraqibank.personal', 'com.sslwireless.fastpay', 'iq.qicard.qipay.prod'];
const PAYMENT_LABEL = /fib|first iraqi bank|fastpay|superqi|\bqi\b/i;

export const isLikelyPaymentApp = ({ pkg, label }: LauncherApp): boolean => PAYMENT_PACKAGES.includes(pkg) || PAYMENT_LABEL.test(label);
