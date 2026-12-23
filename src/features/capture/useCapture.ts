import { useFocusEffect } from 'expo-router';
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { AppState } from 'react-native';
import { captureStore } from '../../data/captureStore';
import type { Db } from '../../data/sqliteRepository';
import type { CaptureApp, CaptureItem, CaptureRule } from '../../domain/capture/types';
import { type CaptureStatus, captureStatus, type LauncherApp } from '../../platform/notificationCapture';
import { useRepo, useServices } from '../data';
import { useSession, useSessionInternals } from '../session';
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

/** The captured messages, oldest first; [] without a device database. */
export function useCaptureItems(): CaptureItem[] {
  const { db } = useSessionInternals();
  const [loaded, setLoaded] = useState<{ db: Db; items: CaptureItem[] } | null>(null);
  useEffect(() => {
    if (!db) return;
    const store = captureStore(db);
    let isAlive = true;
    let seq = 0;
    const load = () => {
      const mine = ++seq;
      store.items().then(
        (items) => isAlive && mine === seq && setLoaded({ db, items }),
        () => console.warn('Captured payments could not be read.'),
      );
    };
    const unsubscribe = store.onChange(load);
    load();
    return () => {
      isAlive = false;
      unsubscribe();
    };
  }, [db]);
  return useMemo(() => (loaded && loaded.db === db ? loaded.items : []), [loaded, db]);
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

/** How often to look again while Android has not connected the listener yet. */
const CONNECT_POLL_MS = 2_000;

/**
 * The setup, read again whenever it may have changed: on focus, on the return from Android's settings, after a change of
 * the stored data, and while Android is still connecting. null = not known yet; 'unknown' = could not be read.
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

  const status = setup === null || setup === 'unknown' ? null : setup.status;
  const isConnecting = !!status && status.unsupported === null && status.enabled && status.granted && !status.connected;
  useFocusEffect(
    useCallback(() => {
      if (!isConnecting) return;
      const poll = setInterval(() => void refresh(), CONNECT_POLL_MS);
      return () => clearInterval(poll);
    }, [isConnecting, refresh]),
  );
  return { setup, refresh };
}

/** From third-party pages, so they only sort the picker (spec Ruling 6). */
const PAYMENT_PACKAGES = ['com.firstiraqibank.personal', 'com.sslwireless.fastpay', 'iq.qicard.qipay.prod'];
const PAYMENT_LABEL = /fib|first iraqi bank|fastpay|superqi|\bqi\b/i;

export const isLikelyPaymentApp = ({ pkg, label }: LauncherApp): boolean => PAYMENT_PACKAGES.includes(pkg) || PAYMENT_LABEL.test(label);
