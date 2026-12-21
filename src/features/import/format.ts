import { formatMoney } from '../../domain/money';
import { MONTHS } from '../transactions/format';

/** 20000 → `20,000` (same output on web and Android). */
export const count = (n: number) => formatMoney(n, 'IQD');

/** `1 row`, `4 rows`, `1,500 transactions`. */
export const plural = (n: number, one: string, many: string) => `${count(n)} ${n === 1 ? one : many}`;

/** `2026-12-05` → `5 Dec 2026`. */
export function longDate(iso: string): string {
  const [y, m, d] = iso.split('-').map(Number);
  return `${d} ${MONTHS[m - 1]} ${y}`;
}
