import { fetchLiveRates } from '../../src/platform/fx';

const ok = (body: unknown) => (async () => ({ ok: true, json: async () => body })) as unknown as typeof fetch;

test('fx parses er-api payload', async () => {
  const r = await fetchLiveRates(ok({ rates: { USD: 1, IQD: 1310, EUR: 0.92 } }));
  expect(r).toEqual({ USD: 1_310_000, EUR: 1_423_913 });
});
test('fx returns {} on network error', async () => {
  expect(await fetchLiveRates((async () => { throw new Error('down'); }) as unknown as typeof fetch)).toEqual({});
});
test('fx returns {} on non-200 or missing IQD', async () => {
  expect(await fetchLiveRates((async () => ({ ok: false, json: async () => ({}) })) as unknown as typeof fetch)).toEqual({});
  expect(await fetchLiveRates(ok({ rates: { USD: 1 } }))).toEqual({});
});
