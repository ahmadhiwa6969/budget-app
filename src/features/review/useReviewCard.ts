import { useCallback, useEffect, useRef, useState } from 'react';
import { useTipStore } from '../../ui/components';

/** Device key holding the last month whose review was opened or dismissed. */
export const REVIEW_CARD_KEY = 'review.card';

/** Mounted cards: Plan stays mounted under /review, so opening the review there must reach its card. */
const listeners = new Set<(month: string) => void>();

/** Records on this device that `month`'s review was opened or dismissed, and hides its card. */
export function useMarkReviewHandled(): (month: string) => void {
  const store = useTipStore();
  return useCallback(
    (month: string) => {
      for (const notify of listeners) notify(month);
      void store.set(REVIEW_CARD_KEY, month);
    },
    [store],
  );
}

/** The last month whose review was handled on this device (null: none); undefined until the store answers. */
export function useHandledReview(): string | null | undefined {
  const store = useTipStore();
  // undefined until the store answers, so a handled card never flashes.
  const [handled, setHandled] = useState<string | null | undefined>(undefined);
  // A month handled before the store answers wins over the stored value.
  const touched = useRef(false);

  useEffect(() => {
    let alive = true;
    const onHandled = (month: string) => {
      touched.current = true;
      setHandled(month);
    };
    listeners.add(onHandled);
    store.get(REVIEW_CARD_KEY).then((raw) => {
      if (alive && !touched.current) setHandled(raw);
    });
    return () => {
      alive = false;
      listeners.delete(onHandled);
    };
  }, [store]);

  return handled;
}
