import { applyKey, type KeypadKey } from '../../../src/domain/keypad';
import type { CurrencyCode } from '../../../src/domain/currency';
import type { Subtransaction } from '../../../src/domain/types';
import {
  checkSplits,
  draftsOf,
  isSameSplit,
  partAmount,
  partsToSave,
  type SplitDraft,
  splitEvenly,
  withRest,
} from '../../../src/features/transactions/splits';

const part = (text: string, categoryId: string | null = 'c', more: Partial<SplitDraft> = {}): SplitDraft => ({ categoryId, text, note: null, ...more });
const live = (id: string) => id !== 'gone';
const words = (parts: SplitDraft[], total: number, currency: CurrencyCode = 'IQD') => checkSplits(parts, total, currency, live).missing;
const sub = (id: string, amount: number, name: string | null = null, categoryId = 'c') => ({ id, categoryId, amount, name }) as Subtransaction;
const amounts = (total: number, n: number, currency: CurrencyCode = 'IQD') =>
  splitEvenly(total, n, currency)?.map((text) => partAmount(part(text), currency));

test('says what is missing, the money first', () => {
  expect(words([part('35000'), part('')], 47_250)).toBe('12,250 left to split');
  expect(words([part('35000'), part('13250', null)], 47_250)).toBe('1,000 too much');
  expect(words([part('5'), part('')], 0)).toBe('Enter the total first');
  expect(words([part('5000'), part('')], 5_000)).toBe('Enter an amount for each part');
  expect(words([part('2000'), part('3000', null)], 5_000)).toBe('Choose a category for each part');
  expect(words([part('2000'), part('3000', 'gone')], 5_000)).toBe('Choose a category for each part');
  expect(words([part('2000'), part('3000')], 5_000)).toBeNull();
  expect(words([part('5000')], 5_000)).toBe('Add another part');
  expect(words([part('12.50'), part('')], 2_000, 'USD')).toBe('$7.50 left to split');
});

test('in another currency the digits stay, as those of the total do; lost cents show as missing', () => {
  const parts = [part('7.50'), part('5.75')];
  expect(words(parts, 1_325, 'USD')).toBeNull();
  expect(words(parts, 13, 'IQD')).toBe('1 left to split');
  expect(words([part('7000'), part('5000')], 1_200_000, 'USD')).toBeNull();
});

test('Rest fills what is missing, on top of what is there', () => {
  expect(withRest([part('35000'), part('')], 1, 47_250, 'IQD')).toBe('12250');
  expect(withRest([part('35000'), part('')], 0, 47_250, 'IQD')).toBe('47250');
  expect(withRest([part('12.50'), part('')], 1, 2_000, 'USD')).toBe('7.50');
  expect(withRest([part('47250'), part('')], 1, 47_250, 'IQD')).toBeNull();
  expect(withRest([part('50000'), part('')], 1, 47_250, 'IQD')).toBeNull();
  expect(withRest([part('5'), part('')], 1, 0, 'IQD')).toBeNull();
});

test('Split evenly: notes of 250 when the total is made of them, the remainder first', () => {
  expect(amounts(47_250, 2)).toEqual([23_750, 23_500]);
  expect(amounts(47_250, 3)).toEqual([15_750, 15_750, 15_750]);
  expect(amounts(10_000, 3)).toEqual([3_500, 3_250, 3_250]);
  expect(amounts(1_001, 3)).toEqual([335, 333, 333]);
  // Too little for a note each: whole dinars, never a part of 0.
  expect(amounts(500, 3)).toEqual([168, 166, 166]);
  expect(amounts(2, 3)).toBeUndefined();
  expect(amounts(0, 2)).toBeUndefined();
  expect(amounts(1_000, 3, 'USD')).toEqual([334, 333, 333]);
  expect(splitEvenly(1_000, 3, 'USD')).toEqual(['3.34', '3.33', '3.33']);
});

describe('stored parts', () => {
  test('come in the order they were made, with their notes', () => {
    expect(draftsOf([sub('2', -500), sub('1', -1_250, ' Milk ')], -1_750, 'USD')).toEqual([
      { id: '1', categoryId: 'c', text: '12.50', note: ' Milk ' },
      { id: '2', categoryId: 'c', text: '5.00', note: null },
    ]);
  });

  test('one that goes the other way than the payment is not turned round', () => {
    const drafts = draftsOf([sub('1', -15_000), sub('2', 5_000)], -10_000, 'IQD');
    expect(drafts.map((d) => partAmount(d, 'IQD'))).toEqual([15_000, -5_000]);
    expect(words(drafts, 10_000)).toBe('Enter an amount for each part');
    expect(partsToSave(drafts, drafts, -1, 'IQD').map((p) => p.amount)).toEqual([-15_000, 5_000]);
  });

  test('fewer than two get empty ones to repair them with', () => {
    expect(draftsOf([], -5_000, 'IQD')).toHaveLength(2);
    expect(draftsOf([sub('1', -5_000)], -5_000, 'IQD').map((d) => d.text)).toEqual(['5000', '']);
  });

  test('are the same until an amount, a category, a note or the number of parts changes', () => {
    const was = draftsOf([sub('1', -4_000, 'Milk'), sub('2', -5_000)], -9_000, 'IQD');
    const but = (patch: Partial<SplitDraft>) => [{ ...was[0], ...patch }, was[1]];
    expect(isSameSplit(was, but({ text: '04000' }), 'IQD')).toBe(true);
    for (const patch of [{ text: '4001' }, { categoryId: 'd' }, { note: 'Bread' }, { note: null }, { id: undefined }])
      expect(isSameSplit(was, but(patch), 'IQD')).toBe(false);
    expect(isSameSplit(was, [...was, part('')], 'IQD')).toBe(false);
  });

  test('a note is trimmed only when it was changed', () => {
    const was = draftsOf([sub('1', -4_000, ' Milk '), sub('2', -5_000)], -9_000, 'IQD');
    const saved = partsToSave([was[0], { ...was[1], note: ' Bread ' }, part('1', 'c', { note: '  ' })], was, -1, 'IQD');
    expect(saved.map((p) => [p.id, p.amount, p.name])).toEqual([
      ['1', -4_000, ' Milk '],
      ['2', -5_000, 'Bread'],
      [undefined, -1, null],
    ]);
  });
});

test('random splits: Split evenly and Rest always add up to the total exactly', () => {
  let seed = 20261223;
  const random = (below: number) => {
    seed = (Math.imul(seed, 1103515245) + 12345) >>> 0;
    return Math.floor((seed / 2 ** 32) * below);
  };
  const KEYS: KeypadKey[] = ['0', '1', '2', '3', '4', '5', '6', '7', '8', '9', '000', '.', 'back'];
  const CURRENCIES: CurrencyCode[] = ['IQD', 'USD', 'EUR', 'AED'];
  const typed = (currency: CurrencyCode, keys: number) => {
    let digits = '';
    for (let i = 0; i < keys; i++) digits = applyKey(digits, KEYS[random(KEYS.length)], currency);
    return digits;
  };
  // BigInt, so that the test itself can't round.
  const sum = (parts: SplitDraft[], currency: CurrencyCode) => parts.reduce((s, p) => s + BigInt(partAmount(p, currency)), 0n);
  let evens = 0;
  let rests = 0;
  for (let run = 0; run < 4_000; run++) {
    const currency = CURRENCIES[random(4)];
    // Some are whole notes, some as large as the keypad takes, some at the edge of a safe integer.
    const total = [() => partAmount(part(typed(currency, random(18))), currency), () => 250 * random(4_000), () => Number.MAX_SAFE_INTEGER - random(1_000)][random(3)]();
    const n = 2 + random(8);
    const even = splitEvenly(total, n, currency);
    expect(even === null).toBe(total < n);
    if (even) {
      evens++;
      const parts = even.map((t) => part(t));
      expect(sum(parts, currency)).toBe(BigInt(total));
      const got = parts.map((p) => partAmount(p, currency));
      expect(Math.min(...got)).toBeGreaterThan(0);
      if (currency === 'IQD' && total % 250 === 0 && total >= 250 * n) expect(got.every((a) => a % 250 === 0)).toBe(true);
      expect(words(parts, total, currency)).toBeNull();
    }
    const parts = Array.from({ length: n }, () => part(typed(currency, random(8))));
    const i = random(n);
    const text = withRest(parts, i, total, currency);
    const left = BigInt(total) - sum(parts, currency);
    expect(text === null).toBe(left <= 0n || total === 0);
    if (text !== null) {
      rests++;
      const filled = parts.map((p, j) => (j === i ? { ...p, text } : p));
      expect(sum(filled, currency)).toBe(BigInt(total));
    }
  }
  expect(evens).toBeGreaterThan(1_000);
  expect(rests).toBeGreaterThan(1_000);
});
