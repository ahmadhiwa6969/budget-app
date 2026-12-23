import type { CurrencyCode } from './currency';
import type { RateEntry } from './types';

const latest = (es: RateEntry[]) =>
  es.reduce<RateEntry | null>((best, e) => (!best || e.effectiveAt >= best.effectiveAt ? e : best), null);

/** IQD always 1000; latest active manual entry beats latest live; else null. */
export function effectiveRate(currency: CurrencyCode, entries: RateEntry[]): number | null {
  if (currency === 'IQD') return 1000;
  const mine = entries.filter((e) => e.currency === currency && !e.deleted);
  const manual = latest(mine.filter((e) => e.source === 'manual' && !e.cleared));
  if (manual) return manual.rateMilli;
  return latest(mine.filter((e) => e.source === 'live'))?.rateMilli ?? null;
}

/** Also how a captured payment that failed for want of a rate is recognised later. */
export const noRateMessage = (c: CurrencyCode) => `No exchange rate for ${c}. Set one in Settings → Rates.`;

/** getRate for services: the effective rate from the latest rates rows, or a clear error. */
export function rateGetter(rates: { current: RateEntry[] }) {
  return (c: CurrencyCode): number => {
    const r = effectiveRate(c, rates.current);
    if (r === null) throw new Error(noRateMessage(c));
    return r;
  };
}
