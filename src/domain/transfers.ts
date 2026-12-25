import { uuidv7 } from 'uuidv7';
import { CURRENCIES } from './currency';
import { toIqd } from './money';
import type { Account, Transaction } from './types';

export type TransferInput = {
  /** Id of the from-side row; generated when omitted. */
  id?: string;
  /** Id of the to-side row; generated when omitted. */
  peerId?: string;
  /** Id of the fee's row; generated when omitted. */
  feeId?: string;
  from: Account;
  to: Account;
  /** Minor units, from-account currency, > 0. */
  amount: number;
  /** Minor units, to-account currency; required (> 0) when currencies differ. */
  receivedAmount?: number;
  /** Minor units, from-account currency, ≥ 0. */
  fee?: number;
  feeCategoryId: string;
  date: string;
  time?: string | null;
  name?: string | null;
  /** rateMilli of the from-account currency (IQD → 1000). */
  rateMilliFrom: number;
  /**
   * Category for the on-budget side when exactly one side is an "I owe" (liability) account, e.g.
   * "Debt payments" for a repayment or Ready to Assign for borrowed cash. Refused for any other transfer.
   */
  categoryId?: string | null;
};

/** True when exactly one side is an off-budget "I owe" account: the transfer then carries a category. */
export const isLiabilityTransfer = (a: Account, b: Account) => (a.type === 'liability') !== (b.type === 'liability');

export const DATE_RE = /^\d{4}-\d{2}-\d{2}$/;

export function assertDate(date: string): void {
  if (typeof date !== 'string' || !DATE_RE.test(date)) throw new Error(`Invalid date "${date}" (expected YYYY-MM-DD)`);
}
export function assertInt(value: number, what: string): void {
  if (!Number.isSafeInteger(value)) throw new Error(`Invalid ${what}: ${value} (expected an integer)`);
}
export function assertRate(rateMilli: number): void {
  if (!Number.isSafeInteger(rateMilli) || rateMilli <= 0) throw new Error(`Invalid exchange rate: ${rateMilli}`);
}

/** rateMilli implied by `minor` units being worth `iqd` (half away from zero). */
export function impliedRate(minor: number, currency: Account['currency'], iqd: number): number {
  const num = BigInt(Math.abs(iqd)) * 1000n * 10n ** BigInt(CURRENCIES[currency].decimals);
  const den = BigInt(Math.abs(minor));
  return Number((num * 2n + den) / (den * 2n));
}

/** Pure: builds the two linked transfer rows (+ a fee row on the from account when fee > 0). */
export function buildTransfer(input: TransferInput): Transaction[] {
  const { from, to, amount, fee = 0, rateMilliFrom } = input;
  if (from.id === to.id) throw new Error('Cannot transfer to the same account');
  assertDate(input.date);
  assertInt(amount, 'amount');
  if (amount <= 0) throw new Error('Transfer amount must be positive');
  assertInt(fee, 'fee');
  if (fee < 0) throw new Error('Transfer fee cannot be negative');
  assertRate(rateMilliFrom);
  const categoryId = input.categoryId ?? null;
  if (categoryId !== null && !isLiabilityTransfer(from, to))
    throw new Error('Only a transfer to or from one "I owe" account can have a category');

  let received = amount;
  let iqd: number;
  let fromRate: number;
  let toRate: number;
  if (from.currency === to.currency) {
    fromRate = toRate = from.currency === 'IQD' ? 1000 : rateMilliFrom;
    iqd = toIqd(amount, from.currency, fromRate);
  } else {
    if (input.receivedAmount === undefined || !Number.isSafeInteger(input.receivedAmount) || input.receivedAmount <= 0)
      throw new Error('Cross-currency transfer needs a positive integer receivedAmount');
    received = input.receivedAmount;
    if (to.currency === 'IQD') iqd = received;
    else if (from.currency === 'IQD') iqd = amount;
    else iqd = toIqd(amount, from.currency, rateMilliFrom);
    fromRate = from.currency === 'IQD' ? 1000 : to.currency === 'IQD' ? impliedRate(amount, from.currency, iqd) : rateMilliFrom;
    toRate = to.currency === 'IQD' ? 1000 : impliedRate(received, to.currency, iqd);
  }

  const common = {
    budgetId: from.budgetId,
    updatedAt: '',
    deleted: false,
    date: input.date,
    time: input.time ?? null,
    payeeId: null,
    categoryId: null,
    name: input.name ?? null,
    cleared: 'uncleared' as const,
    approved: true,
    categorySource: 'manual' as const,
    flag: null,
    scheduleId: null,
  };
  const fromId = input.id ?? uuidv7();
  const toId = input.peerId ?? uuidv7();
  const rows: Transaction[] = [
    { ...common, id: fromId, accountId: from.id, amount: -amount, amountIqd: -iqd, rateMilli: fromRate, kind: 'transfer', transferPeerId: toId, transferAccountId: to.id, categoryId: from.type === 'liability' ? null : categoryId },
    { ...common, id: toId, accountId: to.id, amount: received, amountIqd: iqd, rateMilli: toRate, kind: 'transfer', transferPeerId: fromId, transferAccountId: from.id, categoryId: to.type === 'liability' ? null : categoryId },
  ];
  if (fee > 0) {
    rows.push({
      ...common,
      id: input.feeId ?? uuidv7(),
      accountId: from.id,
      amount: -fee,
      amountIqd: toIqd(-fee, from.currency, fromRate),
      rateMilli: fromRate,
      kind: 'normal',
      categoryId: input.feeCategoryId,
      name: 'Transfer fee',
      transferPeerId: null,
      transferAccountId: null,
    });
  }
  return rows;
}
