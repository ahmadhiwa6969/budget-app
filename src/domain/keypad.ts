import { CURRENCIES, CurrencyCode } from './currency';
import { parseAmount } from './money';

export type KeypadKey =
  | '0' | '1' | '2' | '3' | '4' | '5' | '6' | '7' | '8' | '9'
  | '000' | '.' | 'back';

const MAX_INT_DIGITS = 12;

function pushDigit(digits: string, d: string, decimals: number): string {
  const dot = digits.indexOf('.');
  if (dot >= 0) {
    return digits.length - dot - 1 >= decimals ? digits : digits + d;
  }
  if (digits === '0') return d; // replace leading zero
  if (digits.length >= MAX_INT_DIGITS) return digits;
  return digits + d;
}

export function applyKey(digits: string, key: KeypadKey, currency: CurrencyCode): string {
  const { decimals } = CURRENCIES[currency];
  switch (key) {
    case 'back':
      return digits.slice(0, -1);
    case '.':
      if (decimals === 0 || digits.includes('.')) return digits;
      return digits + (digits === '' ? '0.' : '.');
    case '000': {
      if (digits === '' || digits === '0') return digits;
      let out = digits;
      for (let i = 0; i < 3; i++) out = pushDigit(out, '0', decimals);
      return out;
    }
    default:
      return pushDigit(digits, key, decimals);
  }
}

export function keypadToMinor(digits: string, currency: CurrencyCode): number {
  return parseAmount(digits, currency) ?? 0;
}

/** Keypad digits for a non-negative minor amount ("1250" IQD, "12.50" USD); '' for 0 or less. */
export function digitsOf(minor: number, currency: CurrencyCode): string {
  if (minor <= 0) return '';
  const { decimals } = CURRENCIES[currency];
  if (decimals === 0) return String(minor);
  const s = String(minor).padStart(decimals + 1, '0');
  return `${s.slice(0, -decimals)}.${s.slice(-decimals)}`;
}
