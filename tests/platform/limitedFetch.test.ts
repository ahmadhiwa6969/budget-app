/**
 * @jest-environment node
 */
const mockStore = new Map<string, string>();
jest.mock('expo-secure-store', () => ({
  getItemAsync: jest.fn(async (k: string) => mockStore.get(k) ?? null),
  setItemAsync: jest.fn(async (k: string, v: string) => void mockStore.set(k, v)),
  deleteItemAsync: jest.fn(async (k: string) => void mockStore.delete(k)),
}));

import { limitedFetch, NO_ANSWER, SILENCE_MS, toOwner } from '../../src/platform/limitedFetch';
import { createSupabaseClientFor, secureStoreAdapter } from '../../src/platform/supabase';

const URL_ = 'https://example.supabase.co';
const KEY = 'sb-example-auth-token';
/** What the platform's fetch was asked, and how it answers. */
let asked: { url: string; init: RequestInit }[] = [];
let answer: (url: string, init: RequestInit) => Promise<Response>;
const silence = () => new Promise<never>(() => {});
const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } });

/** A body whose parts arrive when the test says so. */
function slowBody() {
  let to!: ReadableStreamDefaultController<Uint8Array>;
  const body = new ReadableStream<Uint8Array>({ start: (c) => void (to = c) });
  return { body, send: (bytes: Uint8Array) => to.enqueue(bytes), close: () => to.close() };
}

const realFetch = globalThis.fetch;
beforeEach(() => {
  jest.useFakeTimers({ doNotFake: ['nextTick', 'setImmediate', 'queueMicrotask'] });
  mockStore.clear();
  asked = [];
  globalThis.fetch = ((url: string, init: RequestInit) => {
    asked.push({ url: `${url}`, init });
    return answer(`${url}`, init);
  }) as typeof fetch;
});
afterEach(() => {
  jest.useRealTimers();
  globalThis.fetch = realFetch;
});
const outcome = (p: PromiseLike<unknown>) => {
  const seen: { value?: any; error?: any } = {};
  void Promise.resolve(p).then((v) => (seen.value = v), (e) => (seen.error = e));
  return seen;
};
/** Real turns before and after, for the streams and the storage. */
const turns = async () => {
  for (let i = 0; i < 20; i++) await new Promise((r) => setImmediate(r));
};
const pass = async (ms: number) => {
  await turns();
  await jest.advanceTimersByTimeAsync(ms);
  await turns();
};

describe('limitedFetch', () => {
  test('ends a request that nobody answers after 30 s, and the request itself with it', async () => {
    answer = silence;
    const seen = outcome(limitedFetch('https://x.test/a'));
    await pass(SILENCE_MS - 1);
    expect(seen.error).toBeUndefined();
    await pass(1);
    expect(seen.error.message).toBe(NO_ANSWER);
    expect(asked[0].init.signal!.aborted).toBe(true);
    expect(jest.getTimerCount()).toBe(0);
  });

  test('a large answer that keeps arriving is not cut off, however long it takes, and arrives whole', async () => {
    const slow = slowBody();
    answer = async () => new Response(slow.body, { status: 206, headers: { 'content-range': '0-1/2' } });
    const seen = outcome(limitedFetch('https://x.test/a').then(async (r) => ({ status: r.status, range: r.headers.get('content-range'), text: await r.text() })));
    const bytes = new TextEncoder().encode('قهوة ☕ 47,250');
    for (const b of bytes) {
      await pass(20_000);
      slow.send(Uint8Array.of(b)); // cuts characters in two
    }
    await pass(20_000);
    slow.close();
    await pass(0);
    expect(seen.value).toEqual({ status: 206, range: '0-1/2', text: 'قهوة ☕ 47,250' });
    expect(jest.getTimerCount()).toBe(0);
  });

  test('an answer that stops half-way is ended 30 s later', async () => {
    const slow = slowBody();
    answer = async () => new Response(slow.body);
    const seen = outcome(limitedFetch('https://x.test/a'));
    await pass(25_000);
    slow.send(Uint8Array.of(1));
    await pass(SILENCE_MS - 1);
    expect(seen.error).toBeUndefined();
    await pass(1);
    expect(seen.error.message).toBe(NO_ANSWER);
    expect(asked[0].init.signal!.aborted).toBe(true);
  });

  test('the time to send much on a slow line comes on top', async () => {
    answer = silence;
    const seen = outcome(limitedFetch('https://x.test/a', { method: 'POST', body: 'x'.repeat(100_000) }));
    await pass(SILENCE_MS + 100_000 - 1);
    expect(seen.error).toBeUndefined();
    await pass(1);
    expect(seen.error.message).toBe(NO_ANSWER);
  });

  test('the caller can end it, also before it began', async () => {
    answer = silence;
    const stop = new AbortController();
    const seen = outcome(limitedFetch('https://x.test/a', { signal: stop.signal }));
    stop.abort();
    await pass(0);
    expect(seen.error.name).toBe('AbortError');
    expect(asked[0].init.signal!.aborted).toBe(true);
    await expect(limitedFetch('https://x.test/b', { signal: stop.signal })).rejects.toMatchObject({ name: 'AbortError' });
    expect(asked).toHaveLength(1);
  });

  test('an answer without a body', async () => {
    answer = async () => new Response(null, { status: 204 });
    const res = await limitedFetch('https://x.test/a');
    expect([res.status, await res.text()]).toEqual([204, '']);
  });
});

describe('the Supabase client', () => {
  beforeEach(() => void jest.spyOn(console, 'warn').mockImplementation(() => {})); // the client says that it couldn't renew
  afterEach(() => jest.restoreAllMocks());
  const clients: ReturnType<typeof createSupabaseClientFor>[] = [];
  const client = () => {
    const c = createSupabaseClientFor(URL_, 'anon-key');
    clients.push(c);
    return c;
  };
  afterEach(async () => {
    for (const c of clients.splice(0)) await c.auth.stopAutoRefresh();
  });
  const session = (expiresIn: number) => ({
    access_token: 'old-token',
    refresh_token: 'old-refresh',
    token_type: 'bearer',
    expires_in: 3600,
    expires_at: Math.floor(Date.now() / 1000) + expiresIn,
    user: { id: 'u1', email: 'a@b.c' },
  });
  const signedIn = (expiresIn = 3600) => secureStoreAdapter.setItem(KEY, JSON.stringify(session(expiresIn)));
  const stored = async () => JSON.parse((await secureStoreAdapter.getItem(KEY)) ?? 'null')?.refresh_token ?? null;

  test('sign-in without an answer ends with words for the owner', async () => {
    answer = silence;
    const seen = outcome(client().auth.signInWithPassword({ email: 'a@b.c', password: 'x' }));
    await pass(SILENCE_MS + 1_000);
    expect(seen.value.error.message).toBe(NO_ANSWER);
  });

  test('a request of a table ends as one that did not reach the server, and is not repeated', async () => {
    await signedIn();
    answer = silence;
    const seen = outcome(client().from('budget_members').select('budget_id'));
    await pass(SILENCE_MS);
    expect(seen.value).toMatchObject({ status: 0, data: null, error: { message: expect.stringContaining(NO_ANSWER) } });
    await pass(60_000);
    expect(asked.filter((a) => a.url.includes('/rest/'))).toHaveLength(1);
  });

  test.each([
    ['nobody answers', silence],
    // The client signs out when it can't read a refusal, so a cut one must not get that far.
    ['the answer stops half-way through a refusal', async () => new Response(new ReadableStream({ start: (c) => c.enqueue(Uint8Array.of(123)) }), { status: 400 })],
  ])('a token refresh that is ended (%s) never signs the owner out, and a later one works', async (_, how) => {
    await signedIn(-60);
    const events: string[] = [];
    answer = how;
    const c = client();
    c.auth.onAuthStateChange((e) => void events.push(e));
    await pass(SILENCE_MS + 5_000);
    expect(events).not.toContain('SIGNED_OUT');
    expect(await stored()).toBe('old-refresh');

    answer = async (url) => (url.includes('/auth/v1/token') ? json({ ...session(3600), access_token: 'new-token', refresh_token: 'new-refresh' }) : json([]));
    await pass(120_000); // the client waits a minute after a failure, then looks every 30 s
    expect(await stored()).toBe('new-refresh');
    expect(events).toContain('TOKEN_REFRESHED');
    expect(events).not.toContain('SIGNED_OUT');
  });

  test('while the login cannot be renewed nothing is asked as nobody, which would look like an empty budget', async () => {
    await signedIn(-60);
    answer = async (url) => (url.includes('/auth/') ? silence() : json([]));
    const seen = outcome(client().from('budget_members').select('budget_id'));
    await pass(SILENCE_MS + 5_000);
    expect(seen.value).toMatchObject({ status: 0, data: null });
    expect(asked.filter((a) => a.url.includes('/rest/'))).toHaveLength(0);
  });

  test('photos keep their own limits', async () => {
    await signedIn();
    answer = silence;
    const seen = outcome(client().storage.from('receipts').upload('a/b.jpg', new ArrayBuffer(10)));
    await pass(110_000);
    expect(seen).toEqual({});
  });
});

describe('the sync through that client', () => {
  test('a server that never answers: offline after 30 s, and the next run asks anew', async () => {
    const { phone } = jest.requireActual('../support/pgServer') as typeof import('../support/pgServer');
    const { createSyncEngine, supabaseRemote } = jest.requireActual('../../src/data/sync/syncEngine') as typeof import('../../src/data/sync/syncEngine');
    const BUDGET = '01900000-0000-7000-8000-0000000000a1';
    const later = Math.floor(Date.now() / 1000) + 3600;
    await secureStoreAdapter.setItem(KEY, JSON.stringify({ access_token: 't', refresh_token: 'r', expires_at: later, expires_in: 3600, token_type: 'bearer', user: { id: 'u1' } }));
    const client = createSupabaseClientFor(URL_, 'anon-key');
    const p = await phone(null, BUDGET);
    const engine = createSyncEngine({ db: p.db, repo: p.repo, remote: supabaseRemote(client, BUDGET), budgetId: BUDGET });
    answer = silence;
    const seen = outcome(engine.syncNow());
    await pass(SILENCE_MS - 1_000);
    expect(seen).toEqual({});
    await pass(2_000);
    expect(seen.value).toMatchObject({ status: 'offline' });
    expect(asked).toHaveLength(1);
    expect(asked[0].init.signal!.aborted).toBe(true);

    answer = async () => json([]);
    const next = outcome(engine.syncNow());
    await pass(0);
    expect(next.value).toMatchObject({ status: 'idle' });
    expect(asked.length).toBeGreaterThan(10);
    await client.auth.stopAutoRefresh();
  });
});

test('an error without a message, as of a server whose answer is no text of its own, is an error all the same', () => {
  for (const message of [undefined, null]) expect(toOwner({ message, code: 'X' }, 502)).toMatchObject({ message: '', code: 'X', status: 502 });
});
