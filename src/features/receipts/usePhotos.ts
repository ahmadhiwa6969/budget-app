import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { Platform } from 'react-native';
import { uuidv7 } from 'uuidv7';
import { NOT_A_PHOTO, PHOTO_TOO_BIG } from '../../data/receiptStore';
import { PHOTO_NOT_SENT, PHOTO_NOT_TAKEN } from '../../data/receiptsWeb';
import { RECEIPT_LIMIT_REACHED } from '../../domain/receipts';
import type { DraftPhoto } from '../../domain/draft';
import type { LatePhoto } from '../transactions/draftPhotos';
import { openPhotoTemp, type PhotoSource, pickPhoto, type PreparedPhoto } from '../../platform/pickPhoto';
import { PHOTO_NOT_SAVED } from '../../platform/receiptFiles';
import { useReceiptActions } from './useReceipts';

/** A photo that is picked and isn't with its payment yet. Its id is made once, so that trying again never adds it twice. */
export type PhotoDraft = PreparedPhoto & { id: string; isSending: boolean; error: string | null };
type Removed = { id: string; draft: PhotoDraft | null };

const NOT_ADDED = "The photo couldn't be added. Try again.";
const NOT_REMOVED = "The photo couldn't be removed. Try again.";
const GONE = 'A photo of this payment is no longer on this phone. Add it again.';
const NOT_UNDONE = "The photo couldn't be brought back. Try again.";
const OWN_WORDS = [NOT_A_PHOTO, PHOTO_TOO_BIG, PHOTO_NOT_SENT, PHOTO_NOT_TAKEN, PHOTO_NOT_SAVED, RECEIPT_LIMIT_REACHED];
/** Other errors come from the database or the server. */
const wordsFor = (e: unknown, otherwise: string) => (e instanceof Error && OWN_WORDS.includes(e.message) ? e.message : otherwise);

/** Adding to a payment that is saved takes longer than this only on the web: then the form says what it waits for. */
const SLOW_MS = 700;

/**
 * The photos of a payment while its form is open. It lives in the screen around the form, for they outlast a look at another tab.
 * With `transactionId` they are added at once; without, send() does it once the payment is saved. A photo that is picked while the
 * payment is being saved goes with it. `resumed`: those of an unfinished payment; `late`: one more that Android may still deliver. `onPicking` hears when the camera or the picker opens and
 * when it has answered.
 */
export function usePhotos({
  resumed = [],
  late = null,
  onPicking,
}: { resumed?: DraftPhoto[]; late?: LatePhoto | null; onPicking?: (isPicking: boolean) => void } = {}) {
  const { add, remove, undoRemove } = useReceiptActions();
  // The list itself is a ref: a save goes on after the screen has closed.
  const list = useRef<PhotoDraft[]>([]);
  const [drafts, setDrafts] = useState<PhotoDraft[]>([]);
  const [isPreparing, setPreparing] = useState(false);
  const [isOpening, setOpening] = useState(resumed.length > 0 || late !== null);
  const [isSlow, setSlow] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [removed, setRemoved] = useState<Removed | null>(null);
  const isMounted = useRef(true);
  const isPicking = useRef(false);
  /** The photo that is being taken or made small: false when that failed. Never rejects. */
  const preparing = useRef<Promise<boolean> | null>(null);
  const sending = useRef(new Map<string, Promise<boolean>>());
  const undoable = useRef<PhotoDraft | null>(null);

  const update = useCallback((next: PhotoDraft[]) => {
    list.current = next;
    setDrafts(next);
  }, []);
  const change = useCallback((id: string, to: Partial<PhotoDraft>) => update(list.current.map((d) => (d.id === id ? { ...d, ...to } : d))), [update]);

  useEffect(() => {
    isMounted.current = true;
    return () => {
      isMounted.current = false;
      // The files behind the small pictures. What is still being sent has its bytes.
      for (const d of list.current) d.discard();
      undoable.current?.discard();
    };
  }, []);

  // Taken as they are when the form opens. A save waits for them, as for one that is being made small.
  const first = useRef({ resumed, late, onPicking });
  first.current.onPicking = onPicking;
  useEffect(() => {
    const { resumed, late } = first.current;
    if (!resumed.length && !late) return;
    const open = async () => {
      const found = await Promise.all(resumed.map(openPhotoTemp));
      const there = found.flatMap((p, i): PhotoDraft[] => (p ? [{ ...p, id: resumed[i].id, isSending: false, error: null }] : []));
      if (!isMounted.current) for (const d of there) d.discard();
      if (there.length < resumed.length) setError(GONE);
      update(there);
      const last = await late;
      // The draft can have got it already when it was opened.
      if (last && !resumed.some((p) => p.id === last.id)) {
        if (!isMounted.current) last.discard();
        update([...list.current, { ...last, isSending: false, error: null }]);
      }
      preparing.current = null;
      isPicking.current = false;
      setPreparing(false);
      setOpening(false);
      return there.length === resumed.length;
    };
    isPicking.current = true; // not now
    setPreparing(true);
    preparing.current = open();
  }, [update]);

  /** True when it is with the payment. Twice at a time is once. */
  const sendOne = useCallback(
    (draft: PhotoDraft, transactionId: string): Promise<boolean> => {
      const { id, bytes, width, height } = draft;
      const before = sending.current.get(id);
      if (before) return before;
      change(id, { isSending: true, error: null });
      const run = add({ id, transactionId, bytes, width, height })
        .then(
          () => {
            draft.discard();
            update(list.current.filter((d) => d.id !== id));
            return true;
          },
          (e) => {
            change(id, { isSending: false, error: wordsFor(e, NOT_ADDED) });
            return false;
          },
        )
        .finally(() => sending.current.delete(id));
      sending.current.set(id, run);
      return run;
    },
    [add, change, update],
  );

  /** Adds all to a payment that is saved. False when one isn't added; it stays, and says why. Never throws. */
  const send = useCallback(
    async (transactionId: string): Promise<boolean> => {
      if (!preparing.current && !list.current.length) return true;
      const timer = setTimeout(() => setSlow(true), SLOW_MS);
      const failed = new Set<string>();
      let isReady = true;
      // One after the other, so that they keep their order. One that is picked meanwhile goes with them.
      for (;;) {
        if (preparing.current) isReady = (await preparing.current) && isReady;
        const next = list.current.find((d) => !failed.has(d.id));
        if (!next) break;
        if (!(await sendOne(next, transactionId))) failed.add(next.id);
      }
      clearTimeout(timer);
      setSlow(false);
      return isReady && !failed.size;
    },
    [sendOne],
  );

  const setUndoable = useCallback((next: Removed | null) => {
    if (undoable.current && undoable.current !== next?.draft) undoable.current.discard();
    undoable.current = next?.draft ?? null;
    setRemoved(next);
  }, []);

  /** Returns what the caller has to say when the camera isn't allowed. `onOpen`: the camera or the picker opens now. */
  const pick = useCallback(
    async (source: PhotoSource, transactionId: string | null, onOpen?: () => void): Promise<{ canAskAgain: boolean } | null> => {
      if (isPicking.current) return null;
      // A browser may never say that nothing was chosen: there only a file that is chosen keeps from choosing another.
      isPicking.current = Platform.OS !== 'web';
      setError(null);
      let done = (_isReady: boolean) => {};
      let isReady = true;
      try {
        const result = await pickPhoto(source, () => {
          isPicking.current = true;
          preparing.current = new Promise((resolve) => (done = resolve));
          setPreparing(true);
          first.current.onPicking?.(true);
          onOpen?.();
        });
        if (result.state === 'refused') return { canAskAgain: result.canAskAgain };
        if (result.state === 'cancelled') return null;
        const draft: PhotoDraft = { ...result.photo, id: uuidv7(), isSending: false, error: null };
        // The form was closed: it is only for the payment that was open, or for a save that still waits for it.
        if (!isMounted.current) draft.discard();
        setUndoable(null);
        update([...list.current, draft]);
        if (transactionId) void sendOne(draft, transactionId);
      } catch (e) {
        isReady = false;
        setError((e as Error).message); // pickPhoto() throws only words for the owner
      } finally {
        isPicking.current = false;
        preparing.current = null;
        setPreparing(false);
        first.current.onPicking?.(false);
        done(isReady);
      }
      return null;
    },
    [sendOne, setUndoable, update],
  );

  const removePhoto = useCallback(
    async (id: string) => {
      setError(null);
      const draft = list.current.find((d) => d.id === id) ?? null;
      try {
        if (draft) update(list.current.filter((d) => d.id !== id));
        else await remove(id);
        setUndoable({ id, draft });
      } catch (e) {
        setError(wordsFor(e, NOT_REMOVED));
      }
    },
    [remove, setUndoable, update],
  );

  const undo = useCallback(async () => {
    if (!removed) return;
    setError(null);
    try {
      if (removed.draft) {
        undoable.current = null; // shown again
        update([...list.current, removed.draft]);
      } else await undoRemove(removed.id);
      setUndoable(null);
    } catch (e) {
      setError(wordsFor(e, NOT_UNDONE));
    }
  }, [removed, setUndoable, undoRemove, update]);

  return useMemo(
    () => ({ drafts, isOpening, isPreparing, isSlow, error, canUndo: removed !== null, pick, send, remove: removePhoto, undo }),
    [drafts, isOpening, isPreparing, isSlow, error, removed, pick, send, removePhoto, undo],
  );
}
export type Photos = ReturnType<typeof usePhotos>;
