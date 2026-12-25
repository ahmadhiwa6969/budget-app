/**
 * @jest-environment node
 */
import { bytesOf, RemoteError, supabaseReceipts } from '../../src/data/receiptRemote';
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
