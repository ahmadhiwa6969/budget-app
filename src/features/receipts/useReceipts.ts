import { useCallback, useEffect, useMemo, useState } from 'react';
import type { Picture, UploadState } from '../../data/receiptStore';
import { parseReceipts, type Receipt } from '../../domain/receipts';
import type { BudgetSetting } from '../../domain/types';
import { useReceiptStore } from '../data';
import { useRows } from '../shared/useRows';

/** `upload` is null when the picture is on the server, as far as this device knows. */
export type ReceiptPhoto = Receipt & { upload: UploadState | null };

/**
 * The photos of a payment, the first added first; null until loaded. Live-updating. When they can't be read there are none: the
 * payment itself still works.
 */
export function useReceipts(transactionId: string): ReceiptPhoto[] | null {
  const store = useReceiptStore();
  const settings = useRows<BudgetSetting>('budget_settings', { emptyOnError: true });
  const [uploads, setUploads] = useState<Map<string, UploadState>>(new Map());
  useEffect(() => {
    let isCurrent = true;
    let seq = 0;
    const load = () => {
      const mine = ++seq;
      store.uploads().then(
        (now) => isCurrent && mine === seq && setUploads(now),
        () => {}, // the phone's files can't be read; the pictures say so themselves
      );
    };
    const off = store.onChange(load);
    load();
    return () => {
      isCurrent = false;
      off();
    };
  }, [store, settings]);
  return useMemo(
    () => settings && parseReceipts(settings).filter((r) => r.transactionId === transactionId).map((r) => ({ ...r, upload: uploads.get(r.id) ?? null })),
    [settings, uploads, transactionId],
  );
}

/** The ids of the payments that have a photo, for a list; empty until they are read, so that the list doesn't wait. Live-updating. */
export function usePaymentsWithPhoto(): ReadonlySet<string> {
  const settings = useRows<BudgetSetting>('budget_settings', { emptyOnError: true });
  return useMemo(() => new Set(parseReceipts(settings ?? []).map((r) => r.transactionId)), [settings]);
}

/** See ReceiptStore for what each does. */
export function useReceiptActions() {
  const store = useReceiptStore();
  return useMemo(() => ({ add: store.add, remove: store.remove, undoRemove: store.undoRemove, retry: store.retry }), [store]);
}

/** Where to show a photo from; `picture` is null while it is looked for. `retry` looks again. */
export function useReceiptPicture(id: string): { picture: Picture | null; retry(): void } {
  const store = useReceiptStore();
  const [found, setFound] = useState<{ id: string; picture: Picture } | null>(null);
  const [attempt, setAttempt] = useState(0);
  useEffect(() => {
    let isCurrent = true;
    void store.picture(id).then((picture) => isCurrent && setFound({ id, picture }));
    return () => {
      isCurrent = false;
    };
  }, [store, id, attempt]);
  const retry = useCallback(() => {
    setFound(null);
    setAttempt((n) => n + 1);
  }, []);
  return { picture: found?.id === id ? found.picture : null, retry };
}
