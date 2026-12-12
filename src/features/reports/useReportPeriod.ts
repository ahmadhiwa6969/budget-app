import { useCallback, useEffect, useRef, useState } from 'react';
import { PERIODS, type Period } from '../../domain/reports';
import { useTipStore } from '../../ui/components';

export const REPORTS_PERIOD_KEY = 'reports.period';

const isPeriod = (v: string | null): v is Period => PERIODS.some((p) => p.key === v);

/** The selected report period, persisted in the device store under `reports.period`; unknown values mean this month. */
export function useReportPeriod(): { period: Period; setPeriod: (p: Period) => void } {
  const store = useTipStore();
  const [period, setPeriodState] = useState<Period>('this_month');
  // A tap made before the store answers wins over the stored value.
  const touched = useRef(false);

  useEffect(() => {
    let alive = true;
    store.get(REPORTS_PERIOD_KEY).then((raw) => {
      if (alive && !touched.current && isPeriod(raw)) setPeriodState(raw);
    });
    return () => {
      alive = false;
    };
  }, [store]);

  const setPeriod = useCallback(
    (p: Period) => {
      touched.current = true;
      setPeriodState(p);
      void store.set(REPORTS_PERIOD_KEY, p);
    },
    [store],
  );

  return { period, setPeriod };
}
