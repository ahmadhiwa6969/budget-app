import { effectiveRate } from '../../src/domain/rates';
import type { RateEntry } from '../../src/domain/types';

const e = (o: Partial<RateEntry>): RateEntry => ({
  id: 'x', budgetId: 'b', updatedAt: '', deleted: false, currency: 'USD', rateMilli: 1_310_000,
  source: 'live', effectiveAt: '2026-12-09T10:00:00Z', cleared: false, ...o,
});

test('manual beats live until cleared', () => {
  const live = e({ rateMilli: 1_310_000 });
  const manual = e({ source: 'manual', rateMilli: 1_480_000, effectiveAt: '2026-12-09T09:00:00Z' });
  expect(effectiveRate('USD', [live, manual])).toBe(1_480_000);
  expect(effectiveRate('USD', [live, { ...manual, cleared: true }])).toBe(1_310_000);
  expect(effectiveRate('USD', [])).toBeNull();
  expect(effectiveRate('IQD', [])).toBe(1000);
});
test('latest of several live/manual entries wins', () => {
  expect(effectiveRate('USD', [e({ rateMilli: 1 }), e({ rateMilli: 2, effectiveAt: '2026-12-10T00:00:00Z' })])).toBe(2);
  expect(effectiveRate('EUR', [e({})])).toBeNull();
});
