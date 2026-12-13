import { divRoundHalfAway, formatMoney, fromIqd, parseAmount, toIqd, parseRate } from '../../src/domain/money';

test('formats IQD and USD', () => {
  expect(formatMoney(350000,'IQD')).toBe('350,000');
  expect(formatMoney(-18000,'IQD')).toBe('−18,000');
  expect(formatMoney(350000,'IQD',{withCode:true})).toBe('IQD 350,000');
  expect(formatMoney(-50000,'IQD',{withCode:true})).toBe('IQD −50,000');
  expect(formatMoney(42000,'USD')).toBe('$420.00');
});
test('parses eastern digits', () => {
  expect(parseAmount('٢٥٬٠٠٠','IQD')).toBe(25000);
  expect(parseAmount('۲۵,۰۰۰','IQD')).toBe(25000);
  expect(parseAmount('12.5','USD')).toBe(1250);
  expect(parseAmount('١٢٫٥','USD')).toBe(1250);
  expect(parseAmount('abc','IQD')).toBeNull();
});
test('handles 12-digit IQD and BigInt conversion', () => {
  expect(formatMoney(250000000,'IQD')).toBe('250,000,000');
  expect(toIqd(42000,'USD',1480000)).toBe(621600);
  expect(toIqd(99999999999,'USD',1480000)).toBe(1479999999985); // 999,999,999.99 × 1480, half away from zero
  expect(toIqd(-1,'USD',1500)).toBe(0); // −0.01 × 1.5 = −0.015 → rounds to −0, returned as 0
  expect(toIqd(12500,'IQD',1000)).toBe(12500);
});
test('parseRate', () => {
  expect(parseRate('1480')).toBe(1480000);
  expect(parseRate('1478.5')).toBe(1478500);
  expect(parseRate('0')).toBeNull();
});

describe('fromIqd', () => {
  test('inverts toIqd and rounds half away from zero', () => {
    expect(fromIqd(131000, 'USD', 1_310_000)).toBe(10000);
    expect(fromIqd(55020, 'USD', 1_310_000)).toBe(4200);
    expect(fromIqd(500, 'IQD', 1000)).toBe(500);
    expect(fromIqd(1, 'USD', 1_310_000)).toBe(0); // 0.076 cents
    expect(fromIqd(7, 'USD', 1_310_000)).toBe(1); // 0.53 cents
    expect(fromIqd(-7, 'USD', 1_310_000)).toBe(-1);
    expect(fromIqd(0, 'USD', 1_310_000)).toBe(0);
  });
});

test('divRoundHalfAway rounds halves away from zero', () => {
  expect(divRoundHalfAway(5, 2)).toBe(3);
  expect(divRoundHalfAway(-5, 2)).toBe(-3);
  expect(divRoundHalfAway(7, 3)).toBe(2);
  expect(divRoundHalfAway(-7, 3)).toBe(-2);
  expect(divRoundHalfAway(-1, 3)).toBe(0); // not -0
});
