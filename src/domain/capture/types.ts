import type { Account, Category, Payee, ScheduledTransaction, Transaction } from '../types';

/** The currencies a captured message can be in. */
export type CaptureCurrency = 'IQD' | 'USD';

/** What a message can mean. `ignore` is "Not a payment". */
export type CaptureAction = 'spent' | 'money_in' | 'refund' | 'move_out' | 'move_in' | 'ignore';

/** How the separators of a number were read. Anything but `plain` is a guess until the owner picks it. */
export type Reading = 'plain' | 'thousands' | 'decimals';
export type AmountOption = { minor: number; reading: Reading };

export type AmountToken = {
  start: number;
  end: number;
  /** The number as written, without currency or sign. */
  number: string;
  currency: CaptureCurrency | null;
  /** Every possible reading; empty without a currency or when the number cannot be read. */
  options: AmountOption[];
  /** False when the amount may be wrong. A taught reading settles that, unless `alwaysAsk`. */
  sure: boolean;
  /**
   * The number may have swallowed part of a date, or a word beside it changes its worth (`25 ألف`, `5 دينار كويتي`),
   * so no taught reading makes it certain.
   */
  alwaysAsk: boolean;
};

export type CaptureToken = {
  kind: 'word' | 'number' | 'amount' | 'newline';
  norm: string;
  /** Position in the text, without outer punctuation. */
  start: number;
  end: number;
  /** Index into `findAmounts`, for an amount. */
  amountIndex?: number;
  endsClause: boolean;
};

/** Token indexes, inclusive. */
export type NameRange = { from: number; to: number };

export type Guess = { action: CaptureAction | null; amountIndex: number | null; name: NameRange | null };

/** A payment app the owner chose, and the account its payments belong to in each currency. */
export type CaptureApp = { pkg: string; label: string; iqdAccountId: string | null; usdAccountId: string | null };

/** What the owner taught about one wording of one app. `payeeId` is for a wording without a `{name}`. */
export type CaptureRule = {
  id: string;
  pkg: string;
  shape: string;
  action: CaptureAction;
  amountIndex: number;
  currency: CaptureCurrency;
  reading: Reading;
  payeeId: string | null;
  otherAccountId: string | null;
};

/** A stored rule that cannot be read any more: null is a part that nobody knows. */
export type DamagedRule = { pkg: string | null; shape: string | null };

/** A name as messages write it (`nameKey`), and the payee it stands for. */
export type CaptureName = { key: string; payeeId: string };

export type ItemStatus = 'waiting' | 'check' | 'entered' | 'saved' | 'done';

/** Why a message must be checked. When several reasons apply, the first in this order is given. */
export type CheckReason =
  | 'new_message'
  | 'stop_word'
  | 'amount'
  | 'no_account'
  | 'same_again'
  | 'already_entered'
  | 'other_side'
  | 'scheduled'
  | 'money_in'
  | 'new_name'
  | 'failed';

export type CaptureItem = {
  id: string;
  pkg: string;
  postedAt: number;
  text: string | null;
  status: ItemStatus;
  reason: CheckReason | null;
  detail: string | null;
  signedAmount: number | null;
  currency: CaptureCurrency | null;
  transactionId: string | null;
  keepBoth: boolean;
};

export type CaptureContext = {
  apps: CaptureApp[];
  rules: CaptureRule[];
  damagedRules: DamagedRule[];
  names: CaptureName[];
  items: CaptureItem[];
  accounts: Account[];
  transactions: Transaction[];
  schedules: ScheduledTransaction[];
  payees: Payee[];
  categories: Category[];
};

/** What may be the same payment as a message. `other_side` is a plain payment that may be the other half of a move. */
export type Similar =
  | { kind: 'other_side' | 'transaction'; transactionId: string }
  | { kind: 'item'; itemId: string }
  | { kind: 'schedule'; scheduleId: string };

export type CaptureEntry = {
  accountId: string;
  signedAmount: number;
  currency: CaptureCurrency;
  payeeId: string | null;
  categoryId: string | null;
  otherAccountId: string | null;
  date: string;
  time: string;
};

export type Prefill = Guess & {
  reading: Reading;
  accountId: string | null;
  payeeId: string | null;
  otherAccountId: string | null;
  categoryId: string | null;
};

export type Decision =
  | { kind: 'enter'; entry: CaptureEntry }
  /** Not a payment (null), or the other side of a move that is already entered. */
  | { kind: 'done'; transactionId: string | null }
  /** `signedAmount` is null when the amount or its direction is not certain. */
  | { kind: 'check'; reason: CheckReason; prefill: Prefill; signedAmount: number | null; currency: CaptureCurrency | null };
