import { useCallback, useEffect, useRef, useState } from 'react';
import { HORIZONS, type Horizon } from '../../domain/forecast';
import { useTipStore } from '../../ui/components';

export const FORECAST_HORIZON_KEY = 'reports.forecastHorizon';

const parse = (raw: string | null): Horizon | null => HORIZONS.find((h) => String(h) === raw) ?? null;

/** The forecast horizon in months, persisted in the device store under `reports.forecastHorizon`; anything unknown means 6. */
export function useForecastHorizon(): { horizon: Horizon; setHorizon: (h: Horizon) => void } {
  const store = useTipStore();
  const [horizon, setHorizonState] = useState<Horizon>(6);
  // A tap made before the store answers wins over the stored value.
  const touched = useRef(false);

  useEffect(() => {
    let alive = true;
    store.get(FORECAST_HORIZON_KEY).then((raw) => {
      const h = parse(raw);
      if (alive && !touched.current && h !== null) setHorizonState(h);
    });
    return () => {
      alive = false;
    };
  }, [store]);

  const setHorizon = useCallback(
    (h: Horizon) => {
      touched.current = true;
      setHorizonState(h);
      void store.set(FORECAST_HORIZON_KEY, String(h));
    },
    [store],
  );

  return { horizon, setHorizon };
}
