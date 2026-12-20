import { toIqd } from './money';
import type { RevaluationRow } from './revaluation';
import type { Account, Transaction } from './types';

/**
 * Adjusts the cleared balance to the actual one and lists the cleared rows to lock. The adjustment goes
 * to Ready to Assign, except on an off-budget "I owe" account, where it has no category (no budget effect).
 */
export function reconcile(
  account: Account,
  transactions: Transaction[],
  actualBalanceMinor: number,
  date: string,
  rateMilli: number,
  rtaCategoryId: string,
): { adjustment: RevaluationRow | null; toReconcile: string[] } {
  const mine = transactions.filter((t) => !t.deleted && t.accountId === account.id && t.kind !== 'revaluation');
  const clearedBalance = mine.filter((t) => t.cleared !== 'uncleared').reduce((s, t) => s + t.amount, 0);
  const diff = actualBalanceMinor - clearedBalance;
  const rate = account.currency === 'IQD' ? 1000 : rateMilli;
  const adjustment: RevaluationRow | null =
    diff === 0
      ? null
      : {
          accountId: account.id,
          date,
          time: null,
          amount: diff,
          amountIqd: toIqd(diff, account.currency, rate),
          rateMilli: rate,
          payeeId: null,
          categoryId: account.type === 'liability' ? null : rtaCategoryId,
          name: 'Reconciliation adjustment',
          kind: 'adjustment',
          transferPeerId: null,
          transferAccountId: null,
          cleared: 'reconciled',
          approved: true,
          categorySource: 'manual',
          flag: null,
          scheduleId: null,
        };
  return { adjustment, toReconcile: mine.filter((t) => t.cleared === 'cleared').map((t) => t.id) };
}
