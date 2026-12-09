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
