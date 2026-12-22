import type { CurrencyCode } from './currency';

export type Target =
  | { type: 'monthly'; amount: number }
  | { type: 'weekly'; amount: number; weekday: 0 | 1 | 2 | 3 | 4 | 5 | 6 }
  | { type: 'by_date'; amount: number; date: string /* YYYY-MM */ }
  | { type: 'refill'; amount: number }
  | { type: 'spending_limit'; amount: number };

export type RowBase = { id: string; budgetId: string; updatedAt: string; deleted: boolean };

export type Budget = RowBase & { name: string; baseCurrency: 'IQD' };
export type Account = RowBase & {
  name: string;
  type: 'cash' | 'card' | 'wallet' | 'liability';
  currency: CurrencyCode;
  closed: boolean;
  sort: number;
  icon: string | null;
};
export type CategoryGroup = RowBase & { name: string; sort: number; hidden: boolean };
export type Category = RowBase & {
  groupId: string;
  name: string;
  sort: number;
  hidden: boolean;
  icon: string | null;
  color: string | null;
  systemKey: 'rta' | 'bank_fees' | 'fx_rate_change' | null;
  target: Target | null;
};
export type Payee = RowBase & { name: string; defaultCategoryId: string | null };
export type Transaction = RowBase & {
  accountId: string;
  date: string;
  time: string | null;
  amount: number;
  amountIqd: number;
  rateMilli: number;
  payeeId: string | null;
  categoryId: string | null;
  name: string | null;
  kind: 'normal' | 'transfer' | 'adjustment' | 'revaluation' | 'split';
  transferPeerId: string | null;
  transferAccountId: string | null;
  cleared: 'uncleared' | 'cleared' | 'reconciled';
  approved: boolean;
  categorySource: 'manual' | 'learned' | 'captured';
  flag: string | null;
  scheduleId: string | null;
};
export type ScheduleRule = { freq: 'day' | 'week' | 'month' | 'year'; every: number };
export type ScheduledTransaction = RowBase & {
  accountId: string;
  transferAccountId: string | null;
  categoryId: string | null;
  payeeId: string | null;
  name: string | null;
  amount: number;
  rule: ScheduleRule;
  anchorDay: number;
  startDate: string;
  endDate: string | null;
  maxCount: number | null;
  enteredCount: number;
  nextDate: string | null;
  remind: boolean;
};
export type Subtransaction = RowBase & {
  transactionId: string;
  categoryId: string;
  amount: number;
  amountIqd: number;
  name: string | null;
};
export type Assignment = RowBase & { categoryId: string; month: string; amountIqd: number };
export type TransferShortcut = RowBase & {
  name: string;
  fromAccountId: string;
  toAccountId: string;
  amount: number | null;
  fee: number | null;
};
export type RateEntry = RowBase & {
  currency: CurrencyCode;
  rateMilli: number;
  source: 'live' | 'manual';
  effectiveAt: string;
  cleared: boolean;
};

/** Synced per-budget key/value setting; the id is budgetSettingId(budgetId, key). */
export type BudgetSetting = RowBase & { key: string; value: string };

/** Local only, not synced. */
export type Setting = { key: string; value: string };
/** Local only. */
export type Outbox = { table: string; rowId: string; updatedAt: string };
