import { today } from '../../data/serviceUtils';
import { CURRENCIES, type CurrencyCode } from '../../domain/currency';
import { formatMoney, parseAmount } from '../../domain/money';

/** The amount without a symbol or code ("12,500", "12.50"); the currency chip shows the code. */
export const plainAmount = (minor: number, currency: CurrencyCode) =>
  formatMoney(minor, currency, { withCode: true }).slice(currency.length + 1);

/** Keypad digits for a stored (positive) amount: 7000 IQD → "7000", 1250 USD → "12.50". */
export function minorToDigits(minor: number, currency: CurrencyCode): string {
  if (minor === 0) return '';
  const { decimals } = CURRENCIES[currency];
  if (decimals === 0) return String(minor);
  const s = String(minor).padStart(decimals + 1, '0');
  return `${s.slice(0, -decimals)}.${s.slice(-decimals)}`;
}

/** Digits typed for one currency, kept valid for another (an IQD amount drops its fraction). */
export const fitDigits = (digits: string, currency: CurrencyCode) =>
  digits === '' || parseAmount(digits, currency) !== null ? digits : digits.split('.')[0];

/** "1,500" or "1,480.5" for a rateMilli (IQD×1000 per 1 major unit). */
export function formatRate(rateMilli: number): string {
  const int = Math.floor(rateMilli / 1000);
  const frac = String(rateMilli % 1000).padStart(3, '0').replace(/0+$/, '');
  return `${formatMoney(int, 'IQD')}${frac ? `.${frac}` : ''}`;
}

/** Text for a rate input: 1_480_500 → "1480.5". */
export const rateToText = (rateMilli: number) => formatRate(rateMilli).replace(/,/g, '');

/**
 * "1 USD = 1,480 IQD" implied by two amounts of a currency exchange. The foreign side is the "1"
 * (the from side when neither is IQD). Half away from zero, in BigInt.
 */
export function impliedRateLabel(fromMinor: number, from: CurrencyCode, toMinor: number, to: CurrencyCode): string {
  const [base, baseMinor, quote, quoteMinor] = from === 'IQD' ? [to, toMinor, from, fromMinor] : [from, fromMinor, to, toMinor];
  const num = BigInt(quoteMinor) * 1000n * 10n ** BigInt(CURRENCIES[base].decimals);
  const den = BigInt(baseMinor) * 10n ** BigInt(CURRENCIES[quote].decimals);
  const milli = Number((num * 2n + den) / (den * 2n));
  return `1 ${base} = ${formatRate(milli)} ${quote}`;
}

export const nowTime = (d: Date = new Date()) =>
  `${String(d.getHours()).padStart(2, '0')}:${String(d.getMinutes()).padStart(2, '0')}`;

/** A YYYY-MM-DD date moved by `days` (local calendar). */
export function addDays(date: string, days: number): string {
  const [y, m, d] = date.split('-').map(Number);
  return today(new Date(y, m - 1, d + days));
}

export const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];

/** "Today", "Yesterday" or "7 Dec 2026". */
export function dateLabel(date: string, now: string = today()): string {
  if (date === now) return 'Today';
  if (date === addDays(now, -1)) return 'Yesterday';
  const [y, m, d] = date.split('-').map(Number);
  return `${d} ${MONTHS[m - 1]} ${y}`;
}
