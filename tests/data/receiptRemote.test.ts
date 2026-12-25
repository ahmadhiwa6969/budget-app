/**
 * @jest-environment node
 */
import { bytesOf, RemoteError, supabaseReceipts } from '../../src/data/receiptRemote';
import { createSupabaseClientFor } from '../../src/platform/supabase';
import { BUDGET, OTHER_BUDGET } from '../support/fullBudget';
import { type PgServer, pgServer, USER } from '../support/pgServer';

const id = (n: number) => `01900000-0000-7000-8000-${String(n).padStart(12, '0')}`;
const JPEG = new Uint8Array([0xff, 0xd8, 0xff, 0xe0, 1, 2, 3]);
let server: PgServer;
beforeAll(async () => void (server = await pgServer()), 60_000);
beforeEach(async () => {
  await server.restart();
  await server.client.rpc('create_budget', { p_id: BUDGET, p_name: 'Home' });
}, 20_000);
afterEach(() => jest.useRealTimers());
afterAll(() => server.close());

const remote = (budget = BUDGET, user = USER) => supabaseReceipts(server.client, budget, user);
const kindOf = (p: Promise<unknown>) => p.then(() => 'done', (e) => (e instanceof RemoteError ? e.kind : e));
const answer = (status: number, code: string, message = 'no') => void (server.storage.state.before = async () => server.storage.fail(status, code, code, message));

test('up, down again, and gone', async () => {
  await remote().upload(id(1), JPEG);
  expect(await remote().download(id(1))).toEqual(JPEG);
  await remote().remove([id(1), id(2)]);
  expect(await remote().download(id(1))).toBeNull();
  expect(server.storage.state.log).toEqual([`POST ${BUDGET}/${id(1)}.jpg`, `GET ${BUDGET}/${id(1)}.jpg`, `DELETE ${BUDGET}/${id(1)}.jpg ${BUDGET}/${id(2)}.jpg`, `GET ${BUDGET}/${id(1)}.jpg`]);
});

test.each([[false], [true]])('one that the server has already counts as uploaded, and is not replaced (older server: %s)', async (isOld) => {
  server.storage.state.isOld = isOld;
  await remote().upload(id(1), JPEG);
  await remote().upload(id(1), new Uint8Array([0xff, 0xd8, 0xff, 9]));
  expect(await remote().download(id(1))).toEqual(JPEG);
});

test.each([[false], [true]])('refused for good: too large, another type, not allowed (older server: %s)', async (isOld) => {
  server.storage.state.isOld = isOld;
  expect(await kindOf(remote().upload(id(1), new Uint8Array(2 * 1024 * 1024 + 1)))).toBe('refused');
  expect(await kindOf(remote(OTHER_BUDGET).upload(id(1), JPEG))).toBe('refused');
  answer(415, 'InvalidMimeType');
  expect(await kindOf(remote().upload(id(1), JPEG))).toBe('refused');
});

test.each([
  ['the login ran out', 403, 'AccessDenied', 'jwt expired'],
  ['a login the server cannot read', 400, 'InvalidJWT', 'x'],
  ['a server in trouble', 500, 'InternalError', 'x'],
  ['too many requests', 429, 'SlowDown', 'x'],
  // The app may be updated before the migration is there.
  ['no bucket yet', 404, 'NoSuchBucket', 'Bucket not found'],
  // Has the same status as "already there".
  ['another change of the same file going on', 409, 'TransactionError', 'x'],
])('%s: later', async (_, status, code, message) => {
  answer(status, code, message);
  expect(await kindOf(remote().upload(id(1), JPEG))).toBe('later');
  expect(await kindOf(remote().download(id(1)))).toBe('later');
  expect(await kindOf(remote().remove([id(1)]))).toBe('later');
});

test('no connection', async () => {
  server.storage.state.before = async () => {
    throw new TypeError('Network request failed');
  };
  for (const p of [remote().upload(id(1), JPEG), remote().download(id(1)), remote().remove([id(1)])]) expect(await kindOf(p)).toBe('offline');
});

test('what comes instead of a picture, as from a network with a sign-in page, is not taken for one', async () => {
  server.storage.state.before = async () => new Response('<html>', { status: 200 });
  expect(await kindOf(remote().download(id(1)))).toBe('later');
});

test.each([['upload'], ['download'], ['remove']] as const)('%s has an end when nobody answers', async (what) => {
  jest.useFakeTimers();
  server.storage.state.before = () => new Promise(() => {});
  const run = kindOf(what === 'upload' ? remote().upload(id(1), JPEG) : what === 'download' ? remote().download(id(1)) : remote().remove([id(1)]));
  await jest.advanceTimersByTimeAsync(120_000);
  expect(await run).toBe('offline');
  // The request itself, not only the wait for it: Android would keep it open for ever, and has room for five.
  expect(server.storage.state.aborted).toHaveLength(1);
  expect(server.storage.state.open).toBe(0);
});

test('one request at a time, whatever is asked for; the time of each begins with it', async () => {
  const ends: (() => void)[] = [];
  server.storage.state.before = () => new Promise((r) => ends.push(() => r()));
  const r = remote();
  const all = [r.upload(id(1), JPEG), r.download(id(2)), r.remove([id(3)]), r.download(id(4))];
  for (let i = 0; i < 4; i++) {
    while (ends.length <= i) await new Promise((x) => setTimeout(x, 2));
    await new Promise((x) => setTimeout(x, 10));
    expect(ends).toHaveLength(i + 1);
    ends[i]();
  }
  await Promise.all(all);
  expect(server.storage.state.maxOpen).toBe(1);
});

test('ended from outside: the running one is cancelled, one in line never begins, and the next can go', async () => {
  server.storage.state.before = () => new Promise(() => {});
  const r = remote();
  const stop = new AbortController();
  const runs = [kindOf(r.upload(id(1), JPEG, stop.signal)), kindOf(r.remove([id(1)], stop.signal))];
  while (!server.storage.state.open) await new Promise((x) => setTimeout(x, 2));
  stop.abort();
  expect(await Promise.all(runs)).toEqual(['offline', 'offline']);
  expect(server.storage.state.aborted).toHaveLength(1);
  expect(server.storage.state.log).toHaveLength(1);
  server.storage.state.before = async () => {};
  await r.upload(id(1), JPEG);
});

test.each([401, 403, 404, 409, 413])('a page with status %s that is not from the Storage API: not reached, so nothing is taken for refused, there or gone', async (status) => {
  server.storage.state.before = async () => new Response('<html>Sign in to this network', { status });
  for (const p of [remote().upload(id(1), JPEG), remote().download(id(1)), remote().remove([id(1)])]) expect(await kindOf(p)).toBe('offline');
});

test('a gateway in trouble, with a page of its own: later', async () => {
  server.storage.state.before = async () => new Response('<html>', { status: 502 });
  expect(await kindOf(remote().upload(id(1), JPEG))).toBe('later');
});

test('the client that the app makes takes the signal as well', async () => {
  const real = createSupabaseClientFor('http://server', 'key');
  jest.spyOn(real.auth, 'getSession').mockResolvedValue({ data: { session: { user: { id: USER }, access_token: 't' } }, error: null } as never);
  const seen: (AbortSignal | null | undefined)[] = [];
  const before = globalThis.fetch;
  globalThis.fetch = (async (_: string, init: RequestInit) => (seen.push(init.signal), new Response('[]', { status: 200 }))) as never;
  const r = supabaseReceipts(real, BUDGET, USER);
  await r.upload(id(1), JPEG);
  await r.remove([id(1)]);
  await r.download(id(1)).catch(() => {});
  globalThis.fetch = before;
  expect(seen).toHaveLength(3);
  for (const s of seen) expect(s).toBeInstanceOf(AbortSignal);
});

test('nothing is asked as somebody else, or as nobody', async () => {
  expect(await kindOf(remote(BUDGET, 'another').upload(id(1), JPEG))).toBe('later');
  expect(await kindOf(remote(BUDGET, 'another').remove([id(1)]))).toBe('later');
  const nobody = { ...server.client, auth: { getSession: async () => ({ data: { session: null }, error: null }) } };
  expect(await kindOf(supabaseReceipts(nobody as never, BUDGET, USER).remove([id(1)]))).toBe('later');
  expect(server.storage.state.log).toEqual([]);
});

test('errors say nothing of paths', async () => {
  answer(403, 'AccessDenied', `secret ${BUDGET}`);
  const e = await remote().upload(id(1), JPEG).catch((x) => x);
  expect(`${e.message} ${e.stack} ${JSON.stringify(e)} ${e.cause}`).not.toMatch(/secret|01900000/);
});

test('a blob without arrayBuffer, as React Native has it', async () => {
  class FakeReader {
    result: ArrayBuffer | null = null;
    onload = () => {};
    onerror = () => {};
    readAsArrayBuffer() {
      this.result = JPEG.slice().buffer;
      setTimeout(() => this.onload(), 0);
    }
  }
  (globalThis as any).FileReader = FakeReader;
  expect(await bytesOf({} as Blob)).toEqual(JPEG);
  delete (globalThis as any).FileReader;
});
