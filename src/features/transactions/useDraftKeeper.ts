import { useNavigation } from 'expo-router';
import { useEffect, useRef } from 'react';
import { AppState, BackHandler } from 'react-native';
import { uuidv7 } from 'uuidv7';
import type { Also, DraftStore } from '../../data/draftStore';
import type { DraftCommon, DraftForm, DraftPhoto, PaymentDraft } from '../../domain/draft';
import { keepPhotoTemps } from '../../platform/pickPhoto';

/** So long after the last change it is written: never while keys are being pressed. */
const WAIT_MS = 1000;

type Part = { form: DraftForm; currencies: PaymentDraft['currencies'] };

/**
 * Keeps what is typed into a new payment until it is saved, or closed by its owner. The forms tell it what they hold, each time they
 * are drawn; it writes when typing stops, when the app goes to the background and before the camera opens. Without a store (the web,
 * the change of a saved payment) it does nothing but let the payment be saved.
 */
function createKeeper(store: DraftStore | null, budgetId: string | null, resumed: PaymentDraft | null) {
  const id = resumed?.id ?? uuidv7();
  const pass = store?.pass();
  let common: DraftCommon | null = null;
  let isCommonTyped = false;
  let part: Part | null = null;
  let isPartTyped = false;
  let photos: DraftPhoto[] = resumed?.photos ?? [];
  let isPicking = false;
  /** `closed`: by the owner. `saved`: the payment is written. In both nothing is written any more. */
  let phase: 'open' | 'closed' | 'saved' = 'open';
  let isSaving = false;
  let isGone = false;
  let hasStarted = false;
  /** What is stored, or on its way there: '' is nothing, null unknown. */
  let last: string | null = '';
  let timer: ReturnType<typeof setTimeout> | undefined;

  const isWriting = () => store !== null && phase === 'open' && !isSaving && hasStarted;
  function made(): Omit<PaymentDraft, 'savedAt'> | null {
    if (!common || !part || !budgetId) return null;
    const isTyped = isCommonTyped || isPartTyped;
    if (!isTyped && !photos.length && !isPicking) return null;
    return { id, budgetId, ...common, ...part, photos, isPicking, isTyped };
  }
  function flush() {
    clearTimeout(timer);
    if (!isWriting()) return;
    const next = made();
    const text = next ? JSON.stringify(next) : '';
    if (text === last && (!next || store!.isStored(id))) return;
    last = text;
    if (!next) return void store!.remove(id);
    const onlyIfFree = !next.isTyped && !next.photos.length;
    store!.write({ ...next, savedAt: Date.now() }, { pass: pass!, isWanted: isWriting, onlyIfFree }).catch((e: Error) => {
      last = null; // the next change or the background tries again
      console.warn(e.message);
    });
  }
  function changed() {
    if (!isWriting()) return;
    clearTimeout(timer);
    timer = setTimeout(flush, WAIT_MS);
  }

  return {
    common(next: DraftCommon, isTyped: boolean) {
      const isSame = JSON.stringify(next) === JSON.stringify(common);
      common = next;
      isCommonTyped = isTyped;
      if (!isSame) changed();
    },
    form(form: DraftForm, isTyped: boolean, accounts: ({ id: string; currency: DraftCommon['currency'] } | undefined)[]) {
      const next = { form, currencies: Object.fromEntries(accounts.flatMap((a) => (a ? [[a.id, a.currency]] : []))) };
      const isSame = JSON.stringify(next) === JSON.stringify(part);
      part = next;
      isPartTyped = isTyped;
      if (!isSame) changed();
    },
    photos(next: DraftPhoto[]) {
      const isSame = JSON.stringify(next) === JSON.stringify(photos);
      photos = next;
      if (isSame || !isWriting()) return;
      keepPhotoTemps(next.map((p) => p.file)); // at once: the form may close before the draft is written
      flush();
    },
    /** The camera or the picker opens, or has given its answer. */
    picking(to: boolean) {
      isPicking = to;
      flush();
    },
    /** `write` saves the payment, and calls what it gets inside its transaction. */
    async save<R>(write: (also?: Also) => Promise<R>): Promise<R> {
      if (!store || phase === 'saved') return write();
      isSaving = true;
      clearTimeout(timer);
      try {
        const result = await store.finish(id, write);
        phase = 'saved';
        return result;
      } catch (e) {
        isSaving = false;
        last = null; // what was typed just before Save may not be stored yet
        flush();
        // Closed during the save: Home offers it, for the owner thinks that it is saved.
        if (isGone) store.release(id);
        throw e;
      }
    },
    /** The owner closes the form. During a save, the save decides. */
    close() {
      if (!store || phase !== 'open' || isSaving) return;
      const isEmpty = last === '' && !resumed;
      phase = 'closed';
      clearTimeout(timer);
      if (!isEmpty) void store.remove(id);
    },
    start() {
      hasStarted = true;
      isGone = false;
      store?.hold(id);
      if (resumed) {
        const now = made();
        last = now ? JSON.stringify(now) : '';
      }
    },
    /** The form goes. Not closed by the owner: a link or Android took it away, and the draft stays. */
    stop() {
      flush();
      isGone = true;
      if (phase === 'open' && !isSaving) store?.release(id);
    },
    flush,
  };
}
export type DraftKeeper = ReturnType<typeof createKeeper>;

/** Null outside a navigator, as in some tests. */
function useOptionalNavigation() {
  try {
    return useNavigation();
  } catch {
    return null;
  }
}

/** Call it before the hooks that delete something when the screen goes. */
export function useDraftKeeper(store: DraftStore | null, budgetId: string | null, resumed: PaymentDraft | null): DraftKeeper {
  const keeper = useRef<DraftKeeper | null>(null);
  keeper.current ??= createKeeper(store, budgetId, resumed);
  const mine = keeper.current;
  const navigation = useOptionalNavigation();
  useEffect(() => {
    mine.start();
    const app = AppState.addEventListener('change', (s) => {
      if (s !== 'active') mine.flush();
    });
    return () => {
      app?.remove();
      mine.stop();
    };
  }, [mine]);
  // The phone's Back closes the form as X does, unless another screen is over it. With nothing below it Back leaves the app, and the
  // draft stays. Everything else that takes the form away (a link, a restore) keeps it too: the router doesn't say why a screen goes.
  useEffect(() => {
    if (!navigation) return;
    const back = BackHandler.addEventListener('hardwareBackPress', () => {
      if (navigation.isFocused() && navigation.canGoBack()) mine.close();
      return false;
    });
    return () => back.remove();
  }, [navigation, mine]);
  return mine;
}
