import { CURRENCIES, CurrencyCode } from '../domain/currency';
import { limitedFetch } from './limitedFetch';

export const FX_URL = 'https://open.er-api.com/v6/latest/USD';

/** rateMilli (IQD×1000 per 1 unit) by currency. {} on any failure; never throws. */
export async function fetchLiveRates(
  fetchFn: typeof fetch = limitedFetch,
): Promise<Partial<Record<CurrencyCode, number>>> {
  try {
    const res = await fetchFn(FX_URL);
    if (!res.ok) return {};
    const rates = (await res.json())?.rates;
    const iqd = rates?.IQD;
    if (typeof iqd !== 'number' || !(iqd > 0)) return {};
    const out: Partial<Record<CurrencyCode, number>> = {};
    for (const c of Object.keys(CURRENCIES) as CurrencyCode[]) {
      if (c === 'IQD') continue;
      const x = rates[c];
      if (typeof x !== 'number' || !(x > 0)) continue;
      const milli = Math.round((iqd / x) * 1000);
      if (Number.isSafeInteger(milli) && milli > 0) out[c] = milli;
    }
    return out;
  } catch {
    return {};
  }
}
