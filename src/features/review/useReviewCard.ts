import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { today } from '../../data/serviceUtils';
import { firstBudgetMonth, reviewCardMonth } from '../../domain/reports';
import { useTipStore } from '../../ui/components';
import { useReportInput } from '../reports/useReportInput';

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

/** The month Plan's review card offers (null: no card). */
export function useReviewCard(): { month: string | null; dismiss: () => void; markHandled: (month: string) => void } {
  const store = useTipStore();
  const input = useReportInput();
  const markHandled = useMarkReviewHandled();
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

  const firstMonth = useMemo(() => (input ? firstBudgetMonth(input) : null), [input]);
  const month = handled === undefined ? null : reviewCardMonth(today(), handled, firstMonth);
  const dismiss = useCallback(() => {
    if (month !== null) markHandled(month);
  }, [month, markHandled]);

  return { month, dismiss, markHandled };
}
