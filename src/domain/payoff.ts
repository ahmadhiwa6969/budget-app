import { divRoundHalfAway, normalise } from './money';

/** 50 years: beyond this the planner says "More than 50 years". */
export const MAX_MONTHS = 600;

export type Payoff =
  | { kind: 'paid'; months: number; totalPaid: number; interest: number }
  | { kind: 'grows' }
  | { kind: 'tooLong' };

/**
 * Pay `payment` a month off `balance` (minor units) at `aprTenths` (% a year × 10). Each month the
 * remaining balance earns rate/12 interest (rounded half away from zero), then the payment applies; the
 * last payment is the remainder. A payment that doesn't beat the first month's interest grows the debt.
 */
export function payoff(balance: number, payment: number, aprTenths: number): Payoff {
  if (balance <= 0) return { kind: 'paid', months: 0, totalPaid: 0, interest: 0 };
  let left = balance;
  let totalPaid = 0;
  let totalInterest = 0;
  for (let k = 1; k <= MAX_MONTHS; k++) {
    const interest = divRoundHalfAway(left * aprTenths, 12_000);
    if (k === 1 && payment <= interest) return { kind: 'grows' };
    totalInterest += interest;
    const due = left + interest;
    if (payment >= due) return { kind: 'paid', months: k, totalPaid: totalPaid + due, interest: totalInterest };
    totalPaid += payment;
    left = due - payment;
  }
  return { kind: 'tooLong' };
}

/** The "+25%" comparison payment, rounded half away from zero. */
export function boostedPayment(payment: number): number {
  return divRoundHalfAway(payment * 5, 4);
}

/**
 * "% a year" text → tenths of a percent (0…1000); '' is 0; null when not 0–100 with at most one decimal.
 * A comma is a decimal point here (some keyboards' decimal key), and a dot alone or at either end
 * ("5." / ".5" / ".") is accepted so the field never flashes an error mid-typing.
 */
export function parseInterest(text: string): number | null {
  const commas = (text.match(/[,٬]/g) ?? []).length;
  if (commas > 1) return null;
  const s = normalise(text.replace(/[,٬]/, '.'));
  if (s === '') return 0;
  const m = /^(\d{0,3})(?:\.(\d?))?$/.exec(s);
  if (!m) return null;
  const tenths = Number(m[1] || '0') * 10 + Number(m[2] || '0');
  return tenths > 1000 ? null : tenths;
}
