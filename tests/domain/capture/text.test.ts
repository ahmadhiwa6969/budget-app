// Every sample text in this file is invented. None of them shows how a real payment app writes.
import { readFileSync } from 'fs';
import { join } from 'path';

import {
  captureTokens,
  findAmounts,
  MARKERS,
  matchShape,
  MONTHS,
  nameKey,
  nameText,
  readAmount,
  shapeOf,
} from '../../../src/domain/capture/text';
import type { CaptureCurrency, NameRange, Reading } from '../../../src/domain/capture/types';
import gate from '../../fixtures/capture-gate-vectors.json';
import gateReadings from '../../fixtures/capture/gate-vector-readings.json';

const PAID = 'Payment\nYou paid IQD 25,000 at Hiwa Market. Ref ••••••••';
const hiwa: NameRange = { from: 6, to: 7 };
const NAMED = 'payment ⏎ you paid {IQD} at {name} ref #';

const shape = (text: string) => shapeOf(captureTokens(text), null);
const only = (text: string) => {
  const amounts = findAmounts(text);
  expect(amounts).toHaveLength(1);
  return amounts[0];
};

describe('readAmount', () => {
  test.each<[string, CaptureCurrency, [number, Reading][], boolean]>([
    ['25,000', 'IQD', [[25_000, 'plain']], true],
    ['25000.00', 'IQD', [[25_000, 'plain']], true],
    ['25,000.000', 'IQD', [[25_000, 'plain']], true],
    ['٢٥٬٠٠٠', 'IQD', [[25_000, 'plain']], true],
    ['1.250.000', 'IQD', [[1_250_000, 'plain']], true],
    ['25.000', 'IQD', [[25_000, 'thousands'], [25, 'decimals']], false],
    ['25.500', 'IQD', [[25_500, 'thousands']], false],
    ['25 000', 'IQD', [[25_000, 'thousands']], false],
    ['25,000.50', 'IQD', [], false],
    ['0', 'IQD', [], false],
    ['12.50', 'USD', [[1_250, 'plain']], true],
    ['1,250', 'USD', [[125_000, 'plain']], true],
    ['1.250', 'USD', [[125_000, 'thousands'], [125, 'decimals']], false],
    ['12,50', 'USD', [[1_250, 'decimals']], false],
    // Not in the brief's table.
    ['5000', 'IQD', [[5_000, 'plain']], true],
    ['۵۰۰۰', 'IQD', [[5_000, 'plain']], true],
    ['٢٥،٠٠٠', 'IQD', [[25_000, 'plain']], true],
    ['1،250،000', 'IQD', [[1_250_000, 'plain']], true],
    ['25\u00A0000', 'IQD', [[25_000, 'plain']], true],
    ['25\u202F000', 'IQD', [[25_000, 'plain']], true],
    ['1 250\u00A0000', 'IQD', [[1_250_000, 'thousands']], false],
    ['١٢٫٥٠', 'USD', [[1_250, 'plain']], true],
    ['12.5', 'USD', [[1_250, 'plain']], true],
    ['1.255', 'USD', [[125_500, 'thousands']], false],
    ['0.500', 'USD', [[50, 'decimals']], false],
    ['5 000.50', 'USD', [[500_050, 'thousands']], false],
    ['12,50', 'IQD', [], false],
    ['12.50', 'IQD', [], false],
  ])('%s %s', (number, currency, options, sure) => {
    expect(readAmount(number, currency)).toEqual({
      options: options.map(([minor, reading]) => ({ minor, reading })),
      sure,
    });
  });

  test.each(['٢٥،٠٠', '12،50', '48,39,20', '0770,123,4567', '5000,483', '1,250.000.000', '1,250٬000', "1'250", '0770', '', '•••', '1234567890123'])(
    'does not read %s',
    (number) => {
      for (const currency of ['IQD', 'USD'] as const) expect(readAmount(number, currency)).toEqual({ options: [], sure: false });
    },
  );
});

describe('findAmounts', () => {
  test('the span includes the currency beside the number', () => {
    const at = (text: string) => findAmounts(text).map((a) => [text.slice(a.start, a.end), a.number, a.currency]);
    expect(at(PAID)).toEqual([['IQD 25,000', '25,000', 'IQD']]);
    expect(at('Paid $12.50 now')).toEqual([['$12.50', '12.50', 'USD']]);
    expect(at('تم دفع ٢٥٬٠٠٠ د.ع إلى متجر')).toEqual([['٢٥٬٠٠٠ د.ع', '٢٥٬٠٠٠', 'IQD']]);
    expect(at('Amount (IQD): 5000')).toEqual([['IQD): 5000', '5000', 'IQD']]);
    expect(at('Spent 25,000 IQD. Balance: 12.50 USD')).toEqual([
      ['25,000 IQD', '25,000', 'IQD'],
      ['12.50 USD', '12.50', 'USD'],
    ]);
    expect(at('Balance USD 1,250 IQD 5000')).toEqual([
      ['USD 1,250', '1,250', 'USD'],
      ['IQD 5000', '5000', 'IQD'],
    ]);
  });

  test.each(['IQD -5000', 'IQD-5000', 'IQD - 5000', 'IQD −5000', 'IQD + 5000', 'IQD: -5000'])('a sign after the currency: %s', (text) => {
    expect(only(text)).toMatchObject({ number: '5000', currency: 'IQD', sure: true, start: 0, end: text.length });
  });

  test('an amount without a currency is uncertain and has no options', () => {
    expect(only('Balance: 1,250,000')).toMatchObject({ number: '1,250,000', currency: null, options: [], sure: false });
  });

  test('numbers that are not amounts are left out', () => {
    expect(findAmounts('Cafe 11, order 4839, ref ••••')).toEqual([]);
  });

  test.each([
    '• 5,000 IQD',
    'Cafe ••  5,000 IQD',
    'IQD 5000 •••',
    'IQD 5000. ••••••',
    'IQD 5000, ••• left',
    '••••••، ٢٥،٠٠٠ د.ع',
    'IQD 25\n•••',
    'IQD 1, 250,000',
    'USD 12. 50',
    'Cafe 11 5,000 IQD',
    'IQD 25,000 5,000 USD',
  ])('another number right beside it makes an amount uncertain, but teaching can settle it: %s', (text) => {
    const amounts = findAmounts(text);
    expect(amounts.length).toBeGreaterThan(0);
    for (const a of amounts) expect(a).toMatchObject({ sure: false, alwaysAsk: false });
  });

  test.each([
    'Balance USD 1,250,000 USD ••••',
    '25,000 IQD ••••••',
    '25,000 IQD - ••••••',
    '25,000 IQD – ••••••',
    // The hidden number may be the real amount, wherever the visible one stands.
    '•• Dec •••• IQD, fee 1.00 USD',
    'Amount (IQD): ••••, fee 1.00 USD',
    'IQD -••••, fee 1.00 USD',
  ])('a hidden number beside a currency makes every amount uncertain: %s', (text) => {
    for (const a of findAmounts(text)) expect(a).toMatchObject({ sure: false, alwaysAsk: false });
    expect(findAmounts(text).length).toBeGreaterThan(0);
  });

  test('two visible numbers share one currency, or one number has two', () => {
    for (const text of ['5,000 IQD 1,250,000', 'IQD 5,000 USD'])
      for (const a of findAmounts(text)) expect(a.sure).toBe(false);
  });

  test.each([
    '••/Dec/26 500 IQD',
    '••.Dec.26 500 IQD',
    "•• Dec'26 500 IQD",
    '•• Dec’26 500 IQD',
    '••/••/26 500 IQD',
    '•• Dec 5 000 IQD',
    'Order • DECEMBER 5 250 IQD',
    'Dec. 26 500 IQD',
    '••-Dec-26\u00A0500 IQD',
    '•• آب ٥ ٠٠٠ د.ع',
    '•• كانون الأول ٥ ٠٠٠ د.ع',
    '•• أيلول 5 000 IQD',
    '•ی کانوونی یەکەم 5 000 دینار',
    '•• ئەیلوول 5 000 دینار',
  ])('groups split by a space right after a date always ask: %s', (text) => {
    expect(only(text)).toMatchObject({ sure: false, alwaysAsk: true });
  });

  test.each(['Paid 25 000 IQD', 'Paid. 25 000 IQD', 'Condec 25 000 IQD', '•• Dec 5,000 IQD', '•• Dec IQD 5 000'])(
    'other amounts do not always ask: %s',
    (text) => {
      expect(only(text).alwaysAsk).toBe(false);
    },
  );
});

describe('amounts that no reading can express', () => {
  const ALWAYS = { sure: false, alwaysAsk: true };

  test.each([
    'تم دفع د.ع 25 ألف إلى متجر',
    'تم دفع •• ألف و 500 دينار',
    'پارەدان •• هەزار و ٥٠٠ دینار درا',
    'تم دفع • مليون و 250,000 دينار',
    'Paid IQD 25 K to Ali',
    'Paid IQD 25 thousand at Hiwa',
    'Paid $2 million',
    'Paid $2 mn',
    'Paid $2 bn',
    'IQD 25 (thousand)',
    '25 IQD thousand',
    'Amount in thousand IQD 25',
    '•• thousand and 500 IQD',
    '••K, 500 IQD',
    '•• ألف و500 دينار',
    '•• ألف دينار و 500 دينار',
    'د.ع 25 ألفاً',
    'د.ع 5 آلاف',
    'د.ع 2 مليونين',
    'د.ع 3 ملايين',
    'د.ع 1 مليار',
    'IQD ٢ ملیۆن',
    'IQD ٢ ملیار',
    'IQD ٢٥ هەزاری',
    '$5 and •• cents',
    '5 دينار و ••• فلس',
    '5 دۆلار و نیو',
    // A lone letter right after a small number, also at the end of a sentence.
    'Paid IQD 25 K. Thank you',
    'Paid IQD 25 K.',
    // Number words.
    '1,000 دينار وخمسمائة',
    '1,000 دينار و خمسمئة',
    '1,000 دينار وخمس مئة',
    '1,000 دينار وثلاثمائة وخمسين',
    '1,000 دينار ومئتان',
    '1,000 دينار ومية',
    '1,000 دينار وثلاثة آلاف',
    '1,000 دينار وخمسون',
    'خمسمائة و 50 دينار',
    '١,٠٠٠ دینار و پێنجسەد',
    '١,٠٠٠ دینار و پێنج سەد',
    '١,٠٠٠ دینار و دووسەد',
    '١,٠٠٠ دینار و سێ هەزار',
    '١,٠٠٠ دینار و پەنجا',
    '1,000 IQD and five hundred',
    // The payment is the amount times a hidden number.
    'Paid 5,000 IQD x •',
    'Paid 5,000 IQD x•',
    'Paid 5,000 IQD each',
    'Paid • x 5,000 IQD',
    'دفع 5,000 د.ع × •',
    'دفع • × 5,000 د.ع',
    // Also when the hidden number has decimals.
    'Paid 5,000 IQD x •.•',
    'Paid 750 IQD x ••.• L',
    'Paid •.• x 5,000 IQD',
    'دفع •.•• × 5,000 د.ع',
  ])('a scale word or a smaller unit: %s', (text) => {
    expect(only(text)).toMatchObject(ALWAYS);
  });

  test.each([
    'تم دفع 5 دينار كويتي',
    'تم دفع 5 دينار أردني',
    'دفع 5 دينار بحريني',
    'دفع 5 دولار كندي',
    'دفع 5 دولارات أسترالية',
    'دفع 5 دينارًا كويتيًا',
    'Paid $100 CAD',
    'Paid $100 (AUD)',
    'Paid $100 cad',
    'Paid CAD $100',
    'Paid $100 Canadian',
    '٥ دیناری کوەیتی درا',
    '٥ دیناری ئوردنی درا',
    '٥ دۆلاری کەنەدی درا',
    '٥ دۆلاری ئوسترالی درا',
    '٥ دیناری بەحرەینی درا',
  ])("another country's currency: %s", (text) => {
    expect(only(text)).toMatchObject(ALWAYS);
  });

  test.each([
    'Paid 5,000 IQD at Kmart',
    '5,000 IQD K-Mart',
    'Cafe K 5,000 IQD',
    '5,000 IQD Millionaire',
    'تم دفع 5,000 د.ع الفرات',
    'تم دفع 5,000 دينار عراقي',
    'دفع 5 دولار أمريكي',
    '٥,٠٠٠ دیناری عێراقی درا',
    '5,000 IQD try again',
    '5,000 IQD and thanks',
    '5,000 IQD و شكرا',
    '5,000 د.ع و ستار',
    // The end of a card number, or a line that starts with a star, is not a multiple.
    'Purchase 5,000 IQD *••••',
    'Purchase 5,000 IQD x••••',
    'Card ••••* 5,000 IQD',
    '5,000 IQD\n* ••/••/••••',
    '5,000 IQD\n* •• Dec',
    // Initials and shop names.
    'Paid 5,000 IQD\nM. Ali',
    'Paid 5,000 IQD\nK Market',
    'Paid 5,000 IQD M. Ali',
    'Paid 500 IQD M. Ali',
    'Paid IQD 5,000 M. Ali',
    'Paid 5,000 IQD B•B Shop',
  ])('other words beside an amount leave it certain: %s', (text) => {
    expect(only(text)).toMatchObject({ sure: true, alwaysAsk: false });
  });

  test('a hidden number with a scale word may be the real amount', () => {
    expect(only('Paid •• thousand at Hiwa. Fee 250 IQD')).toMatchObject({ sure: false, alwaysAsk: false });
  });
});

test('long repetitive texts are read quickly', () => {
  const start = Date.now();
  for (const part of ['5,000 IQD ', '• ', '•• Dec ', 'الف ', 'a•b•', '•-', ' ', 'و ', '$5 x ', '•am ', '« ', '«', 'كانون ', 'Tue ', 'Tue ••/•• ', 'یەک شەممە '])
    captureTokens(`${part.repeat(1_000).slice(0, 980)} 5,000 IQD`);
  expect(Date.now() - start).toBeLessThan(2_000);
});

describe('gate vectors', () => {
  const kept = gate.vectors.flatMap((v) => ('keep' in v && typeof v.keep === 'string' ? [v.keep] : []));

  test('every kept text has at least one amount, each certain or marked uncertain', () => {
    expect(kept.length).toBeGreaterThan(100);
    for (const text of kept) expect(findAmounts(text).length).toBeGreaterThan(0);
  });

  test('each reading is the one checked by hand', () => {
    const readings = Object.fromEntries(
      kept.map((text) => [
        text,
        findAmounts(text).map((a) =>
          a.sure ? `${a.currency} ${a.options.map((o) => o.minor).join('|')}` : a.alwaysAsk ? 'always ask' : 'uncertain',
        ),
      ]),
    );
    expect(readings).toEqual(gateReadings.readings);
  });
});

describe('the gate and the reader know the same words', () => {
  const kotlin = readFileSync(
    join(__dirname, '../../../modules/notification-capture/android/src/main/java/app/budget/capture/core/CaptureGate.kt'),
    'utf8',
  );
  /** The string literals of a Kotlin declaration, joined, up to the next blank line or declaration. */
  const literalsOf = (declaration: string) => {
    const from = kotlin.indexOf(declaration);
    expect(from).toBeGreaterThan(-1);
    const [body] = kotlin.slice(from + declaration.length).split(/\n\s*(?:private|\/\*\*|\n)/);
    return [...body.matchAll(/"((?:[^"\\]|\\.)*)"/g)].map((m) => m[1].replace(/\\(.)/g, '$1')).join('');
  };

  test('currency markers', () => {
    expect(literalsOf('val MARKER = Regex(')).toBe(`(?<!$LATIN)(?:${MARKERS})(?!$LATIN)`);
  });

  test('month names', () => {
    expect(literalsOf('const val MONTH =')).toBe(`(?:${MONTHS})(?![\\p{L}\\p{N}])`);
  });
});

describe('tokens and names', () => {
  test('clause ends, line breaks and hidden numbers', () => {
    const tokens = captureTokens('Paid,  IQD 5,000.\r\n\n(Ali) G-•••• on ••/••/•••• ••:•• !');
    expect(tokens.map((t) => [t.kind, t.norm, t.endsClause])).toEqual([
      ['word', 'paid', true],
      ['amount', '{IQD}', true],
      ['newline', '⏎', false],
      ['word', 'ali', false],
      ['word', 'g-#', false],
      ['word', 'on', false],
      ['number', '#', false],
      ['number', '#', false],
    ]);
    expect(tokens[1].amountIndex).toBe(0);
  });

  test('zero-width joiners do not change a word', () => {
    expect(shape('پارە\u200Cدان')).toBe(shape('پارەدان'));
  });

  test('nameText keeps the writing, nameKey does not', () => {
    const text = 'Paid IQD 5,000 at «CARREFOUR  Ebl ••».';
    const tokens = captureTokens(text);
    expect(nameText(text, tokens, { from: 4, to: 6 })).toBe('CARREFOUR  Ebl ••');
    // Picked together with its guillemets.
    expect(nameText(text, tokens, { from: 3, to: 7 })).toBe('CARREFOUR  Ebl ••');
    expect(nameKey('CARREFOUR  Ebl ••')).toBe('carrefour ebl ••');
    expect(nameKey('«Hiwa Market».')).toBe('hiwa market');
    expect(nameKey('مقهى أحمد')).toBe(nameKey('مقهي احمد'));
    expect(nameKey('❌ Hiwa')).not.toBe(nameKey('Hiwa'));
    // A hidden number is not a known one.
    expect(nameKey('Cafe ••')).not.toBe(nameKey('Cafe 11'));
  });
});

describe('shapes', () => {
  test('shapes', () => {
    expect(shape(PAID)).toBe('payment ⏎ you paid {IQD} at hiwa market ref #');
    expect(shapeOf(captureTokens(PAID), hiwa)).toBe(NAMED);
    expect(nameText(PAID, captureTokens(PAID), hiwa)).toBe('Hiwa Market');
    expect(shape('Balance\nBalance: 1,250,000')).toBe('balance ⏎ balance {?}');
    expect(shape('پارەدان\n٢٥,٠٠٠ دینار نێردرا')).toBe('پارەدان ⏎ {IQD} نێردرا');
  });

  test('signs, symbols and emoji stay in the shape', () => {
    for (const at of [
      (s: string) => `${s}25,000 IQD Hiwa Market`,
      (s: string) => `${s} 25,000 IQD Hiwa Market`,
      (s: string) => `(${s}25,000 IQD) Hiwa Market`,
      (s: string) => `IQD ${s}25,000 Hiwa Market`,
      (s: string) => `IQD ${s} 25,000 Hiwa Market`,
      (s: string) => `IQD${s}25,000 Hiwa Market`,
      (s: string) => `${s}IQD 25,000 Hiwa Market`,
      (s: string) => `Amount (IQD): ${s}25,000 Hiwa Market`,
      (s: string) => `25,000 IQD${s} Hiwa Market`,
    ])
      expect(new Set(['', '+', '-'].map((s) => shape(at(s)))).size).toBe(3);
    expect(shape('IQD −5000')).toBe(shape('IQD -5000'));
    expect(new Set(['✅ Paid 5,000 IQD', '❌ Paid 5,000 IQD', 'Paid 5,000 IQD', '↑ Paid 5,000 IQD'].map(shape)).size).toBe(4);
  });

  test.each([
    ['25,000 IQD Hiwa', ['(25,000 IQD) Hiwa', '(25,000) IQD Hiwa', '[25,000 IQD] Hiwa', '( 25,000 IQD ) Hiwa', '(25,000 IQD). Hiwa', '(IQD 25,000) Hiwa']],
    ['IQD 25,000 Hiwa', ['(IQD 25,000) Hiwa', 'IQD (25,000) Hiwa', '(IQD: 25,000) Hiwa']],
    ['$12.50 Hiwa', ['($12.50) Hiwa']],
    ['25,000', ['(25,000)']],
    ['-25,000 IQD', ['(-25,000 IQD)', '-(25,000 IQD)']],
    ['✅ 25,000 IQD', ['(✅ 25,000 IQD)']],
    ['Amount (IQD): 5000', ['(Amount (IQD): 5000)']],
  ])('brackets around an amount change the shape: %s', (bare, bracketed) => {
    for (const text of bracketed) expect([text, shape(text)]).not.toEqual([text, shape(bare)]);
  });

  test.each([
    ['تحويل إليّ\nعلي 5,000 د.ع', 'تحويل إلى\nعلي 5,000 د.ع'],
    ['Ali » Sara 5,000 IQD', 'Ali « Sara 5,000 IQD'],
    ['Ali › Sara 5,000 IQD', 'Ali ‹ Sara 5,000 IQD'],
    ['Ali» Sara 5,000 IQD', 'Ali« Sara 5,000 IQD'],
    ['Ali› Sara 5,000 IQD', 'Ali‹ Sara 5,000 IQD'],
    ['Ali »Sara 5,000 IQD', 'Ali «Sara 5,000 IQD'],
    ['Ali»Sara 5,000 IQD', 'Ali«Sara 5,000 IQD'],
    ['»5,000 IQD', '«5,000 IQD'],
    ['5,000 IQD»', '5,000 IQD«'],
    ['Card ••••», 5,000 IQD', 'Card ••••«, 5,000 IQD'],
    ['دَفعت 5,000 د.ع', 'دُفعت 5,000 د.ع'],
    ['••to•• 5,000 IQD', '••from•• 5,000 IQD'],
    ['••-to-•• 5,000 IQD', '••-at-•• 5,000 IQD'],
    ['••CR•• 5,000 IQD', '••DR•• 5,000 IQD'],
    ['••paid•• 5,000 IQD', '••sent•• 5,000 IQD'],
    ['FIB••••→NBI•••• 5,000 IQD', 'NBI••••→FIB•••• 5,000 IQD'],
    ['FIB••••>NBI•••• 5,000 IQD', 'NBI••••>FIB•••• 5,000 IQD'],
    ['Ali••→Sam•• 5,000 IQD', 'Sam••→Ali•• 5,000 IQD'],
    ['••me•• 5,000 IQD', '••my•• 5,000 IQD'],
    ['••من•• 5,000 IQD', '••الى•• 5,000 IQD'],
    ['+A•F• 5,000 IQD', '-A•F• 5,000 IQD'],
  ])('opposite messages: %s', (a, b) => {
    expect(shape(a)).not.toBe(shape(b));
  });

  test('every arrow is a token of its own', () => {
    expect(shape('Ali»Sara «5,000 IQD»')).toBe('ali » sara « {IQD} »');
    expect(shape('Paid “5,000 IQD” at "Hiwa"')).toBe('paid {IQD} at hiwa');
  });

  test('a name in guillemets is found, replaced and known', () => {
    for (const [text, expected, name] of [
      ['دفع 5,000 د.ع إلى «كافيه».', 'دفع {IQD} إلى « {name} »', 'كافيه'],
      ['Paid 5,000 IQD at « Hiwa Market »', 'paid {IQD} at « {name} »', 'Hiwa Market'],
      ['٥,٠٠٠ دینار درا بۆ ‹هیوا›', '{IQD} درا بۆ ‹ {name} ›', 'هیوا'],
    ]) {
      const tokens = captureTokens(text);
      const first = tokens.findIndex((t) => /[«‹]/.test(t.norm));
      const inside = { from: first + 1, to: tokens.length - 2 };
      const around = { from: first, to: tokens.length - 1 };
      for (const range of [inside, around]) {
        expect(shapeOf(tokens, range)).toBe(expected);
        expect(nameText(text, tokens, range)).toBe(name);
      }
      expect(matchShape(expected, tokens)).toEqual({ name: inside });
    }
    for (const quoted of ['«كافيه»', '« كافيه »', '‹كافيه›', '«كافيه».']) expect(nameKey(quoted)).toBe(nameKey('كافيه'));
  });

  test('an arrow cannot hide in a name', () => {
    for (const text of ['at Ali » Sara 5,000 IQD', 'at Ali« Sara 5,000 IQD', 'at » Ali 5,000 IQD'])
      expect(matchShape('at {name} {IQD}', captureTokens(text))).toBeNull();
  });

  const ENGLISH = [
    'Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Sept', 'Oct', 'Nov', 'Dec', 'January', 'February', 'March',
    'April', 'June', 'July', 'August', 'September', 'October', 'November', 'December',
  ];
  const ARABIC = [
    'كانون الثاني', 'شباط', 'آذار', 'نيسان', 'أيار', 'حزيران', 'تموز', 'آب', 'أيلول', 'تشرين الأول', 'تشرين الثاني', 'كانون الأول',
    'يناير', 'فبراير', 'مارس', 'أبريل', 'مايو', 'يونيو', 'يوليو', 'أغسطس', 'سبتمبر', 'أكتوبر', 'نوفمبر', 'ديسمبر',
    'كانون الثاني/يناير', 'نيسان / أبريل',
  ];
  const KURDISH = [
    'کانوونی دووەم', 'شوبات', 'ئازار', 'نیسان', 'ئایار', 'حوزەیران', 'تەممووز', 'تەمووز', 'ئاب', 'ئەیلوول', 'تشرینی یەکەم',
    'تشرینی دووەم', 'کانوونی یەکەم',
  ];
  test.each([
    ['on •• MONTH •••• ••:••', 'on # # # # {IQD}'],
    ['on MONTH ••, ••••', 'on # # # {IQD}'],
    ['on ••-MONTH-••••', 'on # {IQD}'],
    ['on ••/MONTH/••••', 'on # {IQD}'],
    ['on MONTH ••', 'on # # {IQD}'],
    ['on •• MONTH', 'on # # {IQD}'],
  ])('a date has the same shape in every month: %s', (date, expected) => {
    for (const month of [...ENGLISH, ...ARABIC, ...KURDISH, 'DECEMBER'])
      expect([month, shape(`${date.replace('MONTH', month)}, 5,000 IQD`)]).toEqual([month, expected]);
  });

  const WEEKDAYS = [
    'Mon', 'Tue', 'Tues', 'Wed', 'Thu', 'Thur', 'Thurs', 'Fri', 'Sat', 'Sun', 'Monday', 'TUESDAY', 'Wednesday', 'Thursday', 'Friday',
    'Saturday', 'Sunday',
    'الأحد', 'الاثنين', 'الإثنين', 'الثلاثاء', 'الأربعاء', 'الخميس', 'الجمعة', 'السبت', 'أحد', 'اثنين', 'ثلاثاء', 'أربعاء', 'خميس', 'جمعة', 'سبت',
    'شەممە', 'یەکشەممە', 'یەک شەممە', 'یەک\u200Cشەممە', 'دووشەممە', 'سێشەممە', 'سێ شەممە', 'چوارشەممە', 'پێنجشەممە', 'هەینی', 'جومعە', 'شەمە', 'دووشەمە',
    'شەمبی', 'ئێکشەمبی', 'دووشەمبی', 'سێشەمبی', 'چارشەمبی', 'پێنجشەمبی', 'ئەینی',
  ];
  test.each([
    ['DAY •• Dec', '# # #'],
    ['DAY, •• Dec ••••', '# # # #'],
    ['•• Dec, DAY', '# # #'],
    ['•• Dec •••• DAY', '# # # #'],
    ['•• Dec •••• (DAY)', '# # # #'],
    ['DAY Dec ••, ••••', '# # # #'],
    ['Dec •• DAY', '# # #'],
    ['DAY-••-Dec-••••', '#'],
    ['DAY ••/••/••••', '# #'],
    ['••/••/•••• DAY ••:••', '# # #'],
    ['DAY ••••-••-••', '# #'],
    ['••.••.•••• DAY', '# #'],
    ['DAY ••:•• PM', '# #'],
    ['••:•• PM, DAY', '# #'],
    ['DAY ••nd December', '# # #'],
    ['DAY •• كانون الأول ••••', '# # # #'],
    ['•• كانون الأول •••• DAY', '# # # #'],
    ['DAY ••ی کانوونی یەکەم', '# # #'],
  ])('a weekday beside a date is hidden like its numbers: %s', (date, expected) => {
    for (const day of WEEKDAYS)
      expect([day, shape(`5,000 IQD on ${date.replace('DAY', day)} at Hiwa`)]).toEqual([day, `{IQD} on ${expected} at hiwa`]);
  });

  test('a last name that is also a weekday is not lost', () => {
    const taught = 'تم تحويل 5,000 د.ع إلى علي ••/••/•••• ••:••';
    const tokens = captureTokens(taught);
    const from = tokens.findIndex((t) => t.norm === 'علي');
    const rule = shapeOf(tokens, { from, to: from });
    expect(matchShape(rule, tokens)).toEqual({ name: { from, to: from } });
    for (const last of ['جمعة', 'خميس']) {
      const text = taught.replace('علي', `علي ${last}`);
      const other = captureTokens(text);
      const name = matchShape(rule, other)?.name;
      expect(name && nameText(text, other, name)).toBe(`علي ${last}`);
      expect(nameKey(`علي ${last}`)).not.toBe(nameKey('علي'));
    }
    expect(shape('إلى علي جمعة ••/••/•••• 5,000 د.ع')).not.toBe(shape('إلى علي ••/••/•••• 5,000 د.ع'));
  });

  test('a weekday that is not beside a date stays', () => {
    expect(shape('5,000 IQD at Friday Market')).toBe('{IQD} at friday market');
    expect(shape('5,000 IQD at Black Friday, card ••••')).toBe('{IQD} at black friday card #');
    expect(shape('5,000 IQD at TGI Friday •••• now')).toBe('{IQD} at tgi friday # now');
    expect(shape('Friday 5,000 IQD')).toBe('friday {IQD}');
    expect(shape('5,000 د.ع إلى سوق الجمعة')).toBe('{IQD} إلى سوق الجمعة');
    expect(shape('٥,٠٠٠ دینار بۆ بازاڕی هەینی')).toBe('{IQD} بۆ بازاڕی هەینی');
    expect(shape('Sunny •• Dec, 5,000 IQD')).toBe('sunny # # {IQD}');
  });

  test('day endings and times', () => {
    for (const day of ['•st', '•nd', '•rd', '••th', '••'])
      expect(shape(`on ${day} December, 5,000 IQD`)).toBe('on # # {IQD}');
    expect(shape('••ی کانوونی یەکەم 5,000 IQD')).toBe('# # {IQD}');
    for (const time of ['••:••', '••:•• AM', '••:•• pm', '••:••PM', '••:•• p.m.', '••:•• ص', '••:•• م', '••:•• صباحًا', '••:•• مساءً', '••:•• پ.ن', '••:•• د.ن'])
      expect([time, shape(`5,000 IQD at ${time} ref`)]).toEqual([time, '{IQD} at # ref']);
    // Words that only look like a time or a month.
    expect(shape('I am here, 5,000 IQD')).toBe('i am here {IQD}');
    expect(shape('You may pay 5,000 IQD in May')).toBe('you may pay {IQD} in may');
    expect(shape('••:•• من علي')).toBe('# من علي');
  });

  test('references of letters and digits', () => {
    for (const ref of ['A•F•K••', 'A•AM•', 'AB•-CD••/X•', '•BC••D•', '••••', 'AB-••-C•']) expect([ref, shape(`5,000 IQD ref ${ref}`)]).toEqual([ref, '{IQD} ref #']);
    expect(shape('G-••••••')).toBe('g-#');
    expect(shape('TRXN••K•')).toBe('trxn#');
  });

  test('other brackets do not change the shape', () => {
    expect(shape('Amount (IQD): 5000')).toBe('amount {IQD}');
    expect(shape('Amount [IQD] : -5000')).toBe('amount -{IQD}');
    expect(shape('Paid 5,000 IQD (Hiwa)')).toBe('paid {IQD} hiwa');
    expect(shape('(Hiwa) 5,000 IQD')).toBe('hiwa {IQD}');
    expect(shape('5000 IQD (••••)')).toBe('{IQD} #');
  });

  test('a message cannot spell a placeholder', () => {
    expect(shape('at {name} {IQD}')).toBe('at name iqd');
  });
});

describe('matchShape', () => {
  const match = (text: string, s = NAMED) => {
    const tokens = captureTokens(text);
    const m = matchShape(s, tokens);
    return m && (m.name ? nameText(text, tokens, m.name) : null);
  };
  const paidAt = (name: string) => `Payment\nYou paid IQD 5,000 at ${name}. Ref ••`;

  test('without a name every word must be the same', () => {
    const s = shape(PAID);
    expect(matchShape(s, captureTokens(PAID))).toEqual({ name: null });
    expect(matchShape(s, captureTokens(PAID.replace('Hiwa', 'Dilan')))).toBeNull();
    expect(matchShape(s, captureTokens(PAID + ' declined'))).toBeNull();
  });

  test('a name of 1 to 6 words', () => {
    expect(match(PAID)).toBe('Hiwa Market');
    expect(match(paidAt('City Center Erbil'))).toBe('City Center Erbil');
    expect(match(paidAt('Hiwa'))).toBe('Hiwa');
    expect(match(paidAt('Cafe ••'))).toBe('Cafe ••');
    expect(match(paidAt('One Two Three Four Five Six'))).toBe('One Two Three Four Five Six');
  });

  test.each([
    ['another currency', 'Payment\nYou paid USD 5.00 at Hiwa Market. Ref ••'],
    ['an extra word in the title', 'Payment Declined\nYou paid IQD 5,000 at Hiwa Market. Ref ••'],
    ['a sign', 'Payment\nYou paid +IQD 5,000 at Hiwa Market. Ref ••'],
    ['a 7-word name', paidAt('One Two Three Four Five Six Seven')],
    ['a name holding an amount', paidAt('Hiwa 5,000 IQD Market')],
    ['a name holding a line break', paidAt('Hiwa\nMarket')],
    ['a name with no letter', paidAt('••')],
    ['a symbol in the place of the name', paidAt('❌ Hiwa')],
    ['no name', 'Payment\nYou paid IQD 5,000 at Ref ••'],
  ])('no match: %s', (_, text) => {
    expect(matchShape(NAMED, captureTokens(text))).toBeNull();
  });
});
