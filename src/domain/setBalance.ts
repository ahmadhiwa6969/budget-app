import { toIqd } from './money';
import type { RevaluationRow } from './revaluation';
import type { Account, Transaction } from './types';

/**
 * The adjustment that makes the account's balance exactly `actualMinor`, or null when it already is.
 * The working balance is the sum of the account's live rows (revaluation rows carry no amount).
 * `categoryId` is where the difference goes; an off-budget "I owe" account never has one.
 */
export function balanceAdjustment(
  account: Account,
  transactions: Transaction[],
  actualMinor: number,
  date: string,
  rateMilli: number,
  categoryId: string | null,
): RevaluationRow | null {
  const balance = transactions
    .filter((t) => !t.deleted && t.accountId === account.id && t.kind !== 'revaluation')
    .reduce((s, t) => s + t.amount, 0);
  const diff = actualMinor - balance;
  if (diff === 0) return null;
  const rate = account.currency === 'IQD' ? 1000 : rateMilli;
  return {
    accountId: account.id,
    date,
    time: null,
    amount: diff,
    amountIqd: toIqd(diff, account.currency, rate),
    rateMilli: rate,
    payeeId: null,
    categoryId: account.type === 'liability' ? null : categoryId,
    name: 'Balance adjustment',
    kind: 'adjustment',
    transferPeerId: null,
    transferAccountId: null,
    cleared: 'cleared',
    approved: true,
    categorySource: 'manual',
    flag: null,
    scheduleId: null,
  };
}
