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
