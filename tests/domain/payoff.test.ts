import { boostedPayment, parseInterest, payoff } from '../../src/domain/payoff';

test('no interest: whole months, last payment is the remainder', () => {
  expect(payoff(300_000, 50_000, 0)).toEqual({ kind: 'paid', months: 6, totalPaid: 300_000, interest: 0 });
  expect(payoff(1_000_000, 300_000, 0)).toEqual({ kind: 'paid', months: 4, totalPaid: 1_000_000, interest: 0 });
  expect(payoff(42_000, 10_000, 0)).toEqual({ kind: 'paid', months: 5, totalPaid: 42_000, interest: 0 }); // $420.00 at $100.00
  expect(payoff(0, 10_000, 0)).toEqual({ kind: 'paid', months: 0, totalPaid: 0, interest: 0 });
});

test('12% a year compounds monthly, rounded half away each month', () => {
  // interest 12,000 / 9,120 / 6,211 / 3,273 / 306; last payment 30,910
  expect(payoff(1_200_000, 300_000, 120)).toEqual({ kind: 'paid', months: 5, totalPaid: 1_230_910, interest: 30_910 });
  // +25%: interest 12,000 / 8,370 / 4,704 / 1,001; last payment 101,075
  expect(payoff(1_200_000, 375_000, 120)).toEqual({ kind: 'paid', months: 4, totalPaid: 1_226_075, interest: 26_075 });
  expect(payoff(50, 100, 120)).toEqual({ kind: 'paid', months: 1, totalPaid: 51, interest: 1 }); // 0.5 → 1
});

test('payment equal to the interest grows; one more is over 50 years', () => {
  expect(payoff(1_200_000, 12_000, 120)).toEqual({ kind: 'grows' });
  expect(payoff(1_200_000, 12_001, 120)).toEqual({ kind: 'tooLong' });
  expect(payoff(1_000, 0, 0)).toEqual({ kind: 'grows' });
});

test('600-month cap', () => {
  expect(payoff(600, 1, 0)).toEqual({ kind: 'paid', months: 600, totalPaid: 600, interest: 0 });
  expect(payoff(601, 1, 0)).toEqual({ kind: 'tooLong' });
});

test('boostedPayment is +25% half away', () => {
  expect([50_000, 30_000, 2, 1].map(boostedPayment)).toEqual([62_500, 37_500, 3, 1]);
});

test('parseInterest', () => {
  expect(['', '0', '12', '12.5', '100', '١٢٫٥'].map(parseInterest)).toEqual([0, 0, 120, 125, 1000, 125]);
  expect(['12.55', '100.1', '101', 'abc', '-1'].map(parseInterest)).toEqual([null, null, null, null, null]);
  // A comma is the decimal key on some keyboards; a dot alone or at either end is fine while typing.
  expect(['5,5', '12,0', '5.', '.5', '.', '١٢٫'].map(parseInterest)).toEqual([55, 120, 50, 5, 0, 120]);
  expect(['5,5,5', '1,000', '5..', '..5', '5,55'].map(parseInterest)).toEqual([null, null, null, null, null]);
});
