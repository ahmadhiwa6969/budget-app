import { CURRENCIES, CurrencyCode } from './currency';

const MINUS = '−';

/** Map Arabic-Indic / Persian digits and separators to ASCII; strip whitespace. */
export function normalise(text: string): string {
  return text
    .replace(/[٠-٩]/g, (c) => String(c.charCodeAt(0) - 0x0660))
    .replace(/[۰-۹]/g, (c) => String(c.charCodeAt(0) - 0x06f0))
    .replace(/٫/g, '.') // ٫ decimal
    .replace(/[٬,]/g, '') // ٬ and , thousands
    .replace(/[\s ]/g, '');
}

/** Integer `num / den` (den > 0), rounded half away from zero; never returns -0. */
export function divRoundHalfAway(num: number, den: number): number {
  const abs = Math.abs(num);
  let q = Math.floor(abs / den);
  if (2 * (abs - q * den) >= den) q++;
  return num < 0 && q !== 0 ? -q : q;
}

function groupThousands(intPart: string): string {
  return intPart.replace(/\B(?=(\d{3})+(?!\d))/g, ',');
}

export function parseAmount(text: string, currency: CurrencyCode): number | null {
  const { decimals } = CURRENCIES[currency];
  let s = normalise(text);
  let negative = false;
  if (s.startsWith('-') || s.startsWith(MINUS)) {
    negative = true;
    s = s.slice(1);
  }
  const m = /^(\d*)(?:\.(\d*))?$/.exec(s);
  if (!m) return null;
  const intPart = m[1];
  const frac = m[2] ?? '';
  if (intPart === '' && frac === '') return null;
  if (frac.length > decimals) return null;
  const digits = (intPart || '0') + frac.padEnd(decimals, '0');
  const value = Number(digits);
  if (!Number.isSafeInteger(value)) return null;
  return negative && value !== 0 ? -value : value;
}

export function formatMoney(
  minor: number,
  currency: CurrencyCode,
  opts?: { withCode?: boolean; signDisplay?: 'auto' | 'always' },
): string {
  const { decimals, symbol } = CURRENCIES[currency];
  const abs = Math.abs(minor);
  const str = String(abs).padStart(decimals + 1, '0');
  const intPart = groupThousands(str.slice(0, str.length - decimals));
  const num = decimals > 0 ? `${intPart}.${str.slice(str.length - decimals)}` : intPart;

  let prefix = '';
  if (opts?.withCode) prefix = `${currency} `;
  else if (currency !== 'IQD') prefix = /^[A-Z]+$/.test(symbol) ? `${symbol} ` : symbol;

  let sign = '';
  if (minor < 0) sign = MINUS;
  else if (minor > 0 && opts?.signDisplay === 'always') sign = '+';
  // With the currency code the sign follows it ("IQD −50,000"); with a symbol it leads ("−$5.00").
  return opts?.withCode ? `${prefix}${sign}${num}` : `${sign}${prefix}${num}`;
}

/** Convert minor units of `currency` to IQD using rateMilli (IQD×1000 per 1 major unit). Half away from zero. */
export function toIqd(minor: number, currency: CurrencyCode, rateMilli: number): number {
  const { decimals } = CURRENCIES[currency];
  const num = BigInt(minor) * BigInt(rateMilli);
  const den = 10n ** BigInt(decimals) * 1000n;
  const neg = num < 0n;
  const absNum = neg ? -num : num;
  const q = (absNum * 2n + den) / (den * 2n); // round half up on magnitude
  const result = Number(neg ? -q : q);
  return result === 0 ? 0 : result;
}

/** Inverse of toIqd: minor units of `currency` worth `iqd` at rateMilli. Half away from zero. */
export function fromIqd(iqd: number, currency: CurrencyCode, rateMilli: number): number {
  const { decimals } = CURRENCIES[currency];
  const num = BigInt(iqd) * 10n ** BigInt(decimals) * 1000n;
  const den = BigInt(rateMilli);
  const neg = num < 0n;
  const absNum = neg ? -num : num;
  const q = (absNum * 2n + den) / (den * 2n);
  const result = Number(neg ? -q : q);
  return result === 0 ? 0 : result;
}

/** Parse an exchange rate (IQD per 1 major unit) into rateMilli. Null if invalid, ≤ 0, or > 3 decimals. */
export function parseRate(text: string): number | null {
  const s = normalise(text);
  const m = /^(\d*)(?:\.(\d*))?$/.exec(s);
  if (!m) return null;
  const intPart = m[1];
  const frac = m[2] ?? '';
  if (intPart === '' && frac === '') return null;
  if (frac.length > 3) return null;
  const value = Number((intPart || '0') + frac.padEnd(3, '0'));
  if (!Number.isSafeInteger(value) || value <= 0) return null;
  return value;
}
