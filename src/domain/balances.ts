import { CURRENCIES, type CurrencyCode } from './currency';
import { toIqd } from './money';
import { effectiveRate } from './rates';
import type { Account, RateEntry, Transaction } from './types';

export const isLiability = (a: Account) => a.type === 'liability';

export type Totals = { balance: number; cleared: number };

/** Native balance and cleared balance per account (revaluation rows have amount 0 and change neither). */
export function accountTotals(transactions: Transaction[]): Map<string, Totals> {
  const out = new Map<string, Totals>();
  for (const t of transactions) {
    if (t.deleted) continue;
    const s = out.get(t.accountId) ?? { balance: 0, cleared: 0 };
    s.balance += t.amount;
    if (t.cleared !== 'uncleared') s.cleared += t.amount;
    out.set(t.accountId, s);
  }
  return out;
}

/** IQD value at the current effective rate (the one revaluation uses); null when there is no rate. */
export function iqdValue(minor: number, currency: CurrencyCode, rates: RateEntry[]): number | null {
  if (currency === 'IQD') return minor;
  const rate = effectiveRate(currency, rates);
  return rate === null ? null : toIqd(minor, currency, rate);
}

export type MoneyOnHand = {
  /** IQD, without the "I owe" accounts and without balances that have no exchange rate. */
  total: number;
  /** Some foreign account has no exchange rate, so its balance is not in the total. */
  missingRate: boolean;
};

/** The Total of the Accounts screen. Closed accounts still hold whatever is left in them, so they count. */
export function moneyOnHand(accounts: Account[], totals: Map<string, Totals>, rates: RateEntry[]): MoneyOnHand {
  // Looked up once per currency: a budget can have many accounts and many rates.
  const rateOf = new Map((Object.keys(CURRENCIES) as CurrencyCode[]).map((c) => [c, effectiveRate(c, rates)]));
  let total = 0;
  let missingRate = false;
  for (const a of accounts) {
    if (a.deleted || isLiability(a)) continue;
    const rate = rateOf.get(a.currency) ?? null;
    if (rate === null) missingRate = true;
    else total += toIqd(totals.get(a.id)?.balance ?? 0, a.currency, rate);
  }
  return { total, missingRate };
}
