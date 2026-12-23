import { isInflowCategory } from '../../data/serviceUtils';
import type { CurrencyCode } from '../../domain/currency';
import { formatMoney, parseAmount } from '../../domain/money';
import type { Category, Subtransaction, Transaction } from '../../domain/types';
import { fitDigits, minorToDigits } from './format';

// The arithmetic and the words of a split payment. Whole minor units throughout, so that the parts can add up exactly.

/**
 * One part as entered. `text` holds keypad digits; in another currency they stay as typed, just like the total's. A
 * stored part that goes the other way than its payment starts with a minus: it is shown so, and can't be typed.
 */
export type SplitDraft = {
  /** The stored part this one is. */
  id?: string;
  categoryId: string | null;
  text: string;
  note: string | null;
};

export const EMPTY_PART: SplitDraft = { categoryId: null, text: '', note: null };

/** The smallest note in use. */
const SMALLEST_NOTE_IQD = 250;

export const partAmount = (part: SplitDraft, currency: CurrencyCode): number => parseAmount(fitDigits(part.text, currency), currency) ?? 0;

/** Whether a part can be saved with this category: not a deleted one, and not one for income. */
export const splitCategories = (categories: Category[]) => {
  const ids = new Set(categories.filter((c) => !c.deleted && !isInflowCategory(c)).map((c) => c.id));
  return (id: string) => ids.has(id);
};

const sum = (splits: SplitDraft[], currency: CurrencyCode) => splits.reduce((s, p) => s + BigInt(partAmount(p, currency)), 0n);

/** `missing`: what still keeps the split from being saved, in words; null when it is complete. */
export function checkSplits(
  splits: SplitDraft[],
  total: number,
  currency: CurrencyCode,
  isCategory: (id: string) => boolean,
): { remaining: number; missing: string | null } {
  const remaining = Number(BigInt(total) - sum(splits, currency));
  const missing = () => {
    if (total <= 0) return 'Enter the total first';
    if (remaining > 0) return `${formatMoney(remaining, currency)} left to split`;
    if (remaining < 0) return `${formatMoney(-remaining, currency)} too much`;
    if (splits.length < 2) return 'Add another part';
    if (splits.some((p) => partAmount(p, currency) <= 0)) return 'Enter an amount for each part';
    if (splits.some((p) => p.categoryId === null || !isCategory(p.categoryId))) return 'Choose a category for each part';
    return null;
  };
  return { remaining, missing: missing() };
}

/** The digits of part `i` with what is missing added to it; null when nothing is. */
export function withRest(splits: SplitDraft[], i: number, total: number, currency: CurrencyCode): string | null {
  const remaining = BigInt(total) - sum(splits, currency);
  const filled = remaining + BigInt(partAmount(splits[i], currency));
  return total > 0 && remaining > 0n && filled > 0n ? minorToDigits(Number(filled), currency) : null;
}

/**
 * The digits of `count` equal parts; what can't be divided is in the first. Dinars go in notes of 250 when the total is
 * made of them and there is one for each part. Null when a part would get nothing.
 */
export function splitEvenly(total: number, count: number, currency: CurrencyCode): string[] | null {
  if (total < count) return null;
  const inNotes = currency === 'IQD' && total % SMALLEST_NOTE_IQD === 0 && total >= SMALLEST_NOTE_IQD * count;
  const left = total % (inNotes ? SMALLEST_NOTE_IQD * count : count);
  // Exact: `total - left` is a multiple of `count`.
  const each = (total - left) / count;
  return Array.from({ length: count }, (_, i) => minorToDigits(i === 0 ? each + left : each, currency));
}

/** The parts of a stored split of `amount`, and at least two of them: what is lost can be entered again. */
export function draftsOf(subs: Subtransaction[], amount: number, currency: CurrencyCode): SplitDraft[] {
  const drafts: SplitDraft[] = [...subs]
    .sort((a, b) => (a.id < b.id ? -1 : 1))
    .map((s) => {
      const isOtherWay = s.amount !== 0 && s.amount < 0 !== amount < 0;
      return { id: s.id, categoryId: s.categoryId, text: `${isOtherWay ? '-' : ''}${minorToDigits(Math.abs(s.amount), currency)}`, note: s.name };
    });
  while (drafts.length < 2) drafts.push(EMPTY_PART);
  return drafts;
}

export const isSameSplit = (a: SplitDraft[], b: SplitDraft[], currency: CurrencyCode) =>
  a.length === b.length &&
  a.every(
    (p, i) =>
      p.id === b[i].id &&
      p.categoryId === b[i].categoryId &&
      p.note === b[i].note &&
      partAmount(p, currency) === partAmount(b[i], currency),
  );

/**
 * Whether the parts add up in the account's currency but not in dinars: a save on the web was cut off, or two devices were
 * mixed. (The usual rounding is on one of the parts, so that they do add up.)
 */
export const isOffInDinars = (subs: Subtransaction[], payment: Transaction) => {
  const total = (of: (s: Subtransaction) => number) => subs.reduce((s, p) => s + BigInt(of(p)), 0n);
  return total((s) => s.amount) === BigInt(payment.amount) && total((s) => s.amountIqd) !== BigInt(payment.amountIqd);
};

/** The parts as the services take them. A note that was not changed stays exactly as it is. */
export const partsToSave = (splits: SplitDraft[], stored: SplitDraft[] | null, sign: 1 | -1, currency: CurrencyCode) =>
  splits.map((p) => {
    const was = p.id === undefined ? undefined : stored?.find((s) => s.id === p.id);
    return {
      id: p.id,
      categoryId: p.categoryId ?? '',
      amount: sign * partAmount(p, currency),
      name: was && was.note === p.note ? p.note : p.note?.trim() || null,
    };
  });
