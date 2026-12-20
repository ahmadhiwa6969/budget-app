import fs from 'fs';
import { parseMlAmount, parseMoneyLover, pairTransfers } from '../../src/domain/moneyLover';
import { decodeText } from '../../src/domain/textDecode';

const read = (n: string) => decodeText(new Uint8Array(fs.readFileSync(`tests/fixtures/moneylover/${n}`)));
test('decodeText: UTF-8 BOM stripped, UTF-16LE BOM, invalid bytes', () => {
  expect(decodeText(new Uint8Array([0xef, 0xbb, 0xbf, 0x61]))).toBe('a');
  expect(decodeText(new Uint8Array(Buffer.from('\uFEFFغداء', 'utf16le')))).toBe('غداء');
  expect(decodeText(new Uint8Array([0x61, 0xff, 0x62]))).toBe('a\uFFFDb');
});
test('semicolon-dmy: rows, bad rows, wallets, dates, ids', () => {
  const f = parseMoneyLover(read('semicolon-dmy.csv'));
  expect(f.separator).toBe(';');
  expect(f.dateOrder).toBe('dmy');
  expect(f.rows.map((r) => r.line)).toEqual([2, 3, 4, 5, 6, 9]);
  expect(f.bad).toEqual([
    { line: 7, reason: 'unreadable date "31/02/2026"' },
    { line: 8, reason: 'unreadable amount "abc"' },
  ]);
  expect(f.wallets).toEqual([
    { name: 'Cash', currency: 'IQD', rows: 4, net: 75_000 },
    { name: 'FIB', currency: 'IQD', rows: 2, net: 1_300_000 },
  ]);
  expect([f.firstDate, f.lastDate]).toEqual(['2026-12-05', '2026-12-17']);
  expect(f.rows[0]).toMatchObject({ date: '2026-12-05', amount: -25_000, note: 'غداء', category: 'Food & Beverage', transfer: null });
  expect(f.rows[0].key).not.toBe(f.rows[1].key); // identical rows stay two (#0, #1)
  expect(f.rows[5]).toMatchObject({ payee: 'Ali', transfer: 'out' });
  expect(f.categories).toEqual([
    { name: 'Food & Beverage', rows: 2, incomeOnly: false },
    { name: 'Salary', rows: 1, incomeOnly: true },
  ]);
  const p = pairTransfers(f.rows);
  expect(p.pairs.map((x) => [x.out.line, x.in.line])).toEqual([[5, 6]]);
  expect(p.unpaired.map((r) => r.line)).toEqual([9]);
});
test('comma-mdy-usd: month-first, quoted thousands, multi-line note, currency mismatch, decimal comma', () => {
  const f = parseMoneyLover(read('comma-mdy-usd.csv'));
  expect(f.dateOrder).toBe('mdy');
  expect(f.rows.map((r) => [r.line, r.date, r.amount])).toEqual([
    [2, '2026-12-25', -125_050], [3, '2026-12-01', -1_000], [4, '2026-12-02', -500], [7, '2026-12-04', 123_450],
  ]);
  expect(f.rows[0]).toMatchObject({ note: 'Gift, wrapped', payee: 'Ali', wallet: 'Dollars', currency: 'USD' });
  expect(f.rows[2].note).toBe('line one\nline two');
  expect(f.bad).toEqual([
    { line: 6, reason: 'currency IQD differs from wallet "Dollars" (USD)' },
    { line: 8, reason: 'too many decimals for USD "-1.2345"' },
  ]);
});
test('sep hint, no wallet or currency column, U+2212, spaces, parentheses, month names', () => {
  const f = parseMoneyLover(read('sep-hint.csv'));
  expect(f.wallets).toEqual([{ name: 'Money Lover', currency: 'IQD', rows: 2, net: -5_500 }]);
  expect(f.rows.map((r) => [r.date, r.amount])).toEqual([['2026-12-01', -2_500], ['2026-12-02', -3_000]]);
});
test('UTF-16 tab file with ISO dates', () => {
  const text = 'Date\tCategory\tAmount\tWallet\n2026-12-01\tTaxi\t-5000\tCash\n';
  const f = parseMoneyLover(decodeText(new Uint8Array(Buffer.from('\uFEFF' + text, 'utf16le'))));
  expect(f).toMatchObject({ separator: '\t', rows: [{ date: '2026-12-01', amount: -5_000, wallet: 'Cash', currency: 'IQD' }] });
});
test('no Date or Amount column is refused with the exact copy', () => {
  expect(() => parseMoneyLover(read('no-amount.csv'))).toThrow("This doesn't look like a Money Lover export: it has no Date or Amount column.");
});
test('date order: all ≤ 12 defaults to day-first; mixed evidence picks the order that parses more', () => {
  expect(parseMoneyLover('Date,Amount\n05/06/2026,-1\n').rows[0].date).toBe('2026-06-05');
  const m = parseMoneyLover('Date,Amount\n13/01/2026,-1\n14/01/2026,-1\n01/13/2026,-1\n');
  expect(m.dateOrder).toBe('dmy');
  expect(m.bad).toEqual([{ line: 4, reason: 'unreadable date "01/13/2026"' }]);
});
test('parseMlAmount', () => {
  expect(parseMlAmount('-25.000', 'IQD')).toBe(-25_000);
  expect(parseMlAmount('25,000', 'IQD')).toBe(25_000);
  expect(parseMlAmount('12.5', 'USD')).toBe(1_250);
  expect(parseMlAmount('1,234.56', 'USD')).toBe(123_456);
  expect(parseMlAmount('1.234,56', 'USD')).toBe(123_456);
  expect(parseMlAmount('IQD 3 000', 'IQD')).toBe(3_000);
  expect(parseMlAmount('٢٥٠٠٠', 'IQD')).toBe(25_000);
  expect(parseMlAmount('12.5', 'IQD')).toBe('decimals');
  expect(parseMlAmount('abc', 'IQD')).toBe('unreadable');
});
test('digest is stable and content-sensitive', () => {
  expect(parseMoneyLover('Date,Amount\n05/06/2026,-1\n').digest).toBe(parseMoneyLover('Date,Amount\n05/06/2026,-1\n').digest);
  expect(parseMoneyLover('Date,Amount\n05/06/2026,-1\n').digest).not.toBe(parseMoneyLover('Date,Amount\n05/06/2026,-2\n').digest);
});
test('edge rows: zero amount, unknown currency, blank currency takes the wallet, trailing zeros, symbols', () => {
  const f = parseMoneyLover(
    'Date;Amount;Currency;Wallet;Category\n' +
      '01/12/2026;0;USD;Dollars;A\n' +
      '01/12/2026;-5;XYZ;Dollars;A\n' +
      '01/12/2026;-2.50;;Dollars;A\n' +
      '01/12/2026;$-1.00;USD;Dollars;A\n' +
      '02/12/2026;-25000.00;IQD;Cash;\n' +
      '3 Sept 2026;12 500 د.ع;IQD;Cash;Gift\n',
  );
  expect(f.bad).toEqual([
    { line: 2, reason: 'zero amount' },
    { line: 3, reason: 'unknown currency "XYZ"' },
  ]);
  expect(f.rows.map((r) => [r.line, r.date, r.amount, r.currency])).toEqual([
    [4, '2026-12-01', -250, 'USD'], [5, '2026-12-01', -100, 'USD'], [6, '2026-12-02', -25_000, 'IQD'], [7, '2026-09-03', 12_500, 'IQD'],
  ]);
  expect(f.categories).toEqual([{ name: 'A', rows: 2, incomeOnly: false }, { name: 'Gift', rows: 1, incomeOnly: true }]);
});
test('decodeText: truncated and overlong UTF-8, UTF-16BE', () => {
  expect(decodeText(new Uint8Array([0xe2, 0x82, 0x61]))).toBe('\uFFFDa');
  expect(decodeText(new Uint8Array([0xc0, 0xaf]))).toBe('\uFFFD\uFFFD');
  expect(decodeText(new Uint8Array([0xf0, 0x9f, 0x98, 0x80]))).toBe('😀');
  expect(decodeText(new Uint8Array([0xfe, 0xff, 0x00, 0x61, 0x06, 0x27]))).toBe('aا');
});
