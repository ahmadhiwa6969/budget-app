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
test('a server that never answers: given up after half a minute, so that the next look can begin', async () => {
  jest.useFakeTimers();
  const real = global.fetch;
  global.fetch = (() => new Promise(() => {})) as typeof fetch;
  try {
    const end = jest.fn();
    void fetchLiveRates().then(end);
    await jest.advanceTimersByTimeAsync(29_000);
    expect(end).not.toHaveBeenCalled();
    await jest.advanceTimersByTimeAsync(2_000);
    expect(end).toHaveBeenCalledWith({});
  } finally {
    global.fetch = real;
    jest.useRealTimers();
  }
});
