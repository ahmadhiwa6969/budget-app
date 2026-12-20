import { toIqd } from './money';
import type { Account, Transaction } from './types';
import type { UpsertInput } from '../data/repository';

export type RevaluationRow = UpsertInput<Transaction>;

/** Σ amount of non-deleted transactions on the account. */
export function balanceMinor(account: Account, transactions: Transaction[]): number {
  return transactions.filter((t) => !t.deleted && t.accountId === account.id).reduce((s, t) => s + t.amount, 0);
}

/**
 * At most one revaluation row per foreign currency for `date`. An existing row (same currency + date)
 * is updated in place; if its delta falls to 0 it is returned with amountIqd 0 so the caller may delete it.
 */
export function computeRevaluation(
  accounts: Account[],
  transactions: Transaction[],
  rates: (c: Account['currency']) => number | null,
  date: string,
  existing: Transaction[],
  fxCategoryId: string,
): RevaluationRow[] {
  const out: RevaluationRow[] = [];
  // Closed accounts still hold money, so every non-deleted account of a currency counts. "I owe"
  // (liability) accounts are off-budget: their value never reaches the budget, so they are not revalued.
  const onBudget = accounts.filter((a) => !a.deleted && a.type !== 'liability');
  const currencies = new Set(onBudget.filter((a) => a.currency !== 'IQD').map((a) => a.currency));
  for (const currency of [...currencies].sort()) {
    const rate = rates(currency);
    // No rate: leave any same-day row for this currency untouched (it is simply not returned).
    if (rate === null || rate === undefined) continue;
    const open = onBudget
      .filter((a) => a.currency === currency)
      .sort((a, b) => a.sort - b.sort || (a.id < b.id ? -1 : a.id > b.id ? 1 : 0));
    const carrier = open.find((a) => !a.closed) ?? open[0];
    const ids = new Set(open.map((a) => a.id));
    const prior = existing.find((t) => !t.deleted && t.kind === 'revaluation' && t.date === date && ids.has(t.accountId));
    const txs = transactions.filter((t) => !t.deleted && ids.has(t.accountId) && t.id !== prior?.id);
    const value = open.reduce((s, a) => s + toIqd(balanceMinor(a, transactions), currency, rate), 0);
    const booked = txs.reduce((s, t) => s + t.amountIqd, 0);
    const delta = value - booked;
    if (delta === 0) {
      if (prior) out.push({ ...prior, amountIqd: 0 });
      continue;
    }
    out.push({
      ...(prior ? { id: prior.id } : {}),
      accountId: prior ? prior.accountId : carrier.id,
      date,
      time: null,
      amount: 0,
      amountIqd: delta,
      rateMilli: rate,
      payeeId: null,
      categoryId: fxCategoryId,
      name: 'Rate change',
      kind: 'revaluation',
      transferPeerId: null,
      transferAccountId: null,
      cleared: prior ? prior.cleared : 'cleared',
      approved: true,
      categorySource: 'manual',
      flag: null,
      scheduleId: null,
    });
  }
  return out;
}
