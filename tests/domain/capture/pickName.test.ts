// Every message in this file is invented. None of them shows how a real payment app writes.
import { tapName } from '../../../src/domain/capture/pickName';
import { captureTokens, nameText } from '../../../src/domain/capture/text';
import type { NameRange } from '../../../src/domain/capture/types';

/** Taps these words one after the other; what is chosen then, as written. `undefined` = the last tap does nothing. */
function tap(text: string, words: string[], start: NameRange | null = null) {
  const tokens = captureTokens(text);
  let name: NameRange | null | undefined = start;
  for (const word of words) {
    const at = tokens.findIndex((t) => text.slice(t.start, t.end) === word);
    if (at < 0) throw new Error(`no word ${word}`);
    name = tapName(tokens, name ?? null, at);
  }
  return name ? nameText(text, tokens, name) : name;
}

const EN = 'Payment\nYou paid IQD 25,000 at Hiwa Super Market. Ref ••••';

test('one word, then the range between two, in either order', () => {
  expect(tap(EN, ['Hiwa'])).toBe('Hiwa');
  expect(tap(EN, ['Hiwa', 'Market'])).toBe('Hiwa Super Market');
  expect(tap(EN, ['Market', 'Hiwa'])).toBe('Hiwa Super Market');
});

test('the only chosen word clears; with a range chosen a tap starts again', () => {
  expect(tap(EN, ['Hiwa', 'Hiwa'])).toBeNull();
  expect(tap(EN, ['Hiwa', 'Market', 'Super'])).toBe('Super');
});

test('Arabic and Kurdish, with Latin words and hidden numbers inside', () => {
  const ar = 'تم دفع 25,000 د.ع إلى متجر Hiwa Market فرع •• بنجاح';
  expect(tap(ar, ['متجر', 'Market'])).toBe('متجر Hiwa Market');
  expect(tap(ar, ['Market', 'متجر'])).toBe('متجر Hiwa Market');
  expect(tap(ar, ['متجر', '••'])).toBe('متجر Hiwa Market فرع ••');
  expect(tap('25,000 دینار درا بە بازاڕی هیوا', ['بازاڕی', 'هیوا'])).toBe('بازاڕی هیوا');
});

test('a range never holds an amount, a line break, an arrow or more than six words: the tap starts again', () => {
  expect(tap(EN, ['paid', 'Hiwa'])).toBe('Hiwa');
  expect(tap(EN, ['Payment', 'paid'])).toBe('paid');
  expect(tap('Paid IQD 5,000 Ali → Sara', ['Ali', 'Sara'])).toBe('Sara');
  expect(tap('IQD 5,000 a b c d e f g', ['a', 'g'])).toBe('g');
  expect(tap('IQD 5,000 a b c d e f g', ['a', 'f'])).toBe('a b c d e f');
});

test('arrows, guillemets, amounts and lone numbers cannot be tapped', () => {
  const text = 'IQD 5,000 at «Hiwa» → Shop ›› ref ••••';
  const tokens = captureTokens(text);
  tokens.forEach((t, i) => {
    const word = text.slice(t.start, t.end);
    if (['«', '»', '→', '›', '••••', 'IQD 5,000'].includes(word)) expect([word, tapName(tokens, null, i)]).toEqual([word, undefined]);
  });
  expect(tap(text, ['Hiwa'])).toBe('Hiwa');
});
