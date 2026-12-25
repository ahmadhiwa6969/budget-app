import { useNavigation } from 'expo-router';
import { useEffect, useRef } from 'react';
import { AppState } from 'react-native';
import { uuidv7 } from 'uuidv7';
import type { Also, DraftStore } from '../../data/draftStore';
import type { DraftCommon, DraftForm, DraftPhoto, PaymentDraft } from '../../domain/draft';
import { keepPhotoTemps } from '../../platform/pickPhoto';
import { useHardwareBack } from '../../ui/components';

/** So long after the last change it is written: never while keys are being pressed. */
const WAIT_MS = 1000;

type Part = { form: DraftForm; currencies: PaymentDraft['currencies'] };

/** The forms of new payments that are open, the one in front last. Only that one writes. */
const openForms = new WeakMap<DraftStore, { flush(): void }[]>();
function formsOf(store: DraftStore) {
  let forms = openForms.get(store);
  if (!forms) openForms.set(store, (forms = []));
  return forms;
}

/**
 * Keeps what is typed into a new payment until it is saved, or closed by its owner. The forms tell it what they hold, each time they
 * are drawn; it writes when typing stops, when the app goes to the background and before the camera opens. The writes take their turn in
 * the order in which they are asked for, so the last change wins. Without a store (the web, the change of a saved payment) it does
 * nothing but let the payment be saved.
 */
function createKeeper(store: DraftStore | null, budgetId: string | null, resumed: PaymentDraft | null) {
  const id = resumed?.id ?? uuidv7();
  const pass = store?.pass();
  let common: DraftCommon | null = null;
  let isCommonTyped = false;
  let part: Part | null = null;
  let isPartTyped = false;
  let photos: DraftPhoto[] = resumed?.photos ?? [];
  /** Until the form has the photos of the draft that it goes on with. */
  let isOpening = resumed !== null;
  let isPicking = false;
  /** `closed`: by the owner. `saved`: the payment is written. In both nothing is written any more. */
  let phase: 'open' | 'closed' | 'saved' = 'open';
  let isSaving = false;
  /** On the screen: a form that has gone asks for no write. */
  let isShown = false;
  /** What is stored, or on its way there: '' is nothing, null unknown. */
  let last: string | null = '';
  let changedAt = resumed?.savedAt ?? 0;
  let writes: Promise<void> = Promise.resolve();
  let timer: ReturnType<typeof setTimeout> | undefined;

  const isWriting = () => store !== null && phase === 'open' && isShown && formsOf(store).at(-1) === me;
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
    const isSame = text === last;
    if (isSame && (!next || store!.isStored(id))) return;
    if (!isSame) changedAt = Date.now();
    last = text;
    if (!next) return void (writes = store!.remove(id));
    // Another form can have written its draft since: that one is newer than what hasn't changed here.
    const onlyIfFree = isSame || (!next.isTyped && !next.photos.length);
    // Asked for during a save, it comes after it: the store refuses it then, unless the save has failed.
    const isWanted = () => phase === 'open';
    writes = store!.write({ ...next, savedAt: changedAt }, { pass: pass!, isWanted, onlyIfFree, isOpening }).catch((e: Error) => {
      last = null; // the next change or the background tries again
      console.warn(e.message);
    });
  }
  function changed() {
    if (!isWriting()) return;
    clearTimeout(timer);
    timer = setTimeout(flush, WAIT_MS);
  }
  /** The files are the stored draft's now, or nobody's. */
  const letPhotosGo = () => keepPhotoTemps(me, []);

  const me = {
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
      isOpening = false;
      const isSame = JSON.stringify(next) === JSON.stringify(photos);
      photos = next;
      if (!store || phase !== 'open' || !isShown) return;
      keepPhotoTemps(me, next.map((p) => p.file)); // at once: the form may close before the draft is written
      if (!isSame) flush();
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
      try {
        const result = await store.finish(id, write);
        phase = 'saved';
        clearTimeout(timer);
        letPhotosGo();
        return result;
      } catch (e) {
        isSaving = false;
        // Closed during the save: Home offers it, for the owner thinks that it is saved. What it held was asked to be written then.
        if (!isShown) {
          store.release(id);
          void writes.then(letPhotosGo);
        }
        throw e;
      }
    },
    /** The owner closes the form. During a save, the save decides. */
    close() {
      if (!store || phase !== 'open') return;
      if (isSaving) return flush();
      const isEmpty = last === '' && !resumed;
      phase = 'closed';
      clearTimeout(timer);
      letPhotosGo();
      if (!isEmpty) void store.remove(id);
    },
    start() {
      if (!store) return;
      const forms = formsOf(store);
      forms.at(-1)?.flush(); // the one that this form covers
      forms.push(me);
      isShown = true;
      store.hold(id);
      if (resumed) {
        const now = made();
        last = now ? JSON.stringify(now) : '';
      }
    },
    /** The form goes. Not closed by the owner: a link or Android took it away, and the draft stays. */
    stop() {
      if (!store) return;
      flush();
      isShown = false;
      const forms = formsOf(store);
      forms.splice(forms.indexOf(me), 1);
      if (phase === 'open' && !isSaving) {
        store.release(id);
        void writes.then(letPhotosGo);
      }
      forms.at(-1)?.flush(); // in front again: its draft may have made room for this one
    },
    flush,
  };
  return me;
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
  useHardwareBack(() => {
    if (navigation?.isFocused() && navigation.canGoBack()) mine.close();
    return false;
  });
  return mine;
}
