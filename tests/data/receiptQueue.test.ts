/**
 * @jest-environment node
 */
import { phoneFiles } from '../support/phoneFiles';

let mockPhone = phoneFiles();
jest.mock('../../src/platform/nativeFiles', () => ({ loadFileSystem: async () => mockPhone.fs }));

import { countUnsentPhotos, createReceiptQueue } from '../../src/data/receiptQueue';
import { NOT_A_PHOTO, PHOTO_TOO_BIG, type ReceiptStore } from '../../src/data/receiptStore';
import { supabaseReceipts } from '../../src/data/receiptRemote';
import { readBudget, replaceBudget } from '../../src/data/restore';
import { setSetting } from '../../src/data/sqliteRepository';
import { parseReceipts } from '../../src/domain/receipts';
import type { BudgetSetting } from '../../src/domain/types';
import { deleteReceiptFiles, openReceiptFiles, PHOTO_NOT_SAVED } from '../../src/platform/receiptFiles';
import { BUDGET } from '../support/fullBudget';
import { type Phone, type PgServer, pgServer, phone, USER } from '../support/pgServer';

jest.setTimeout(30_000);
const HOUR = 3_600_000;
const DAY = 24 * HOUR;
let server: PgServer;
let clock = 0;
const jpeg = (size = 50, fill = 1) => new Uint8Array(size).fill(fill).map((v, i) => [0xff, 0xd8, 0xff][i] ?? v);
const photo = (more: object = {}) => ({ bytes: jpeg(), width: 30, height: 40, ...more });

beforeAll(async () => void (server = await pgServer()), 60_000);
beforeEach(async () => {
  await server.restart();
  mockPhone = phoneFiles();
  clock = Date.now();
}, 20_000);
afterEach(() => jest.restoreAllMocks());
afterAll(() => server.close());

const queueOf = (p: Phone, more: Partial<Parameters<typeof createReceiptQueue>[0]> = {}): ReceiptStore =>
  createReceiptQueue({ db: p.db, repo: p.repo, budgetId: BUDGET, openFiles: openReceiptFiles(BUDGET), remote: supabaseReceipts(server.client, BUDGET, USER), now: () => clock, ...more });

async function setup() {
  const p = await phone(server, BUDGET);
  await p.services.seedBudget('Home', ['Groceries']);
  const cash = await p.services.createAccount({ name: 'Cash', type: 'cash', currency: 'IQD', startingBalance: 0 });
  const newPayment = () => p.services.addTransaction({ accountId: cash.id, date: '2026-12-01', amount: -5 });
  const pay = await newPayment();
  await p.sync();
  const q = queueOf(p);
  /** What the app does: sync, then the photos. */
  const cycle = async (of = q) => {
    const { status } = (await p.sync())!;
    await of.run({ isFresh: status === 'idle' });
  };
  const photos = async (of: Phone = p) => parseReceipts(await of.repo.list<BudgetSetting>('budget_settings'));
  return { p, q, pay, newPayment, cycle, photos };
}
const onPhone = () => mockPhone.names().map((n) => n.replace(`/documents/receipts/${BUDGET}_`, '')).sort();
const onServer = () => [...server.storage.files.keys()].map((n) => n.replace(`${BUDGET}/`, '')).sort();
const requests = (method: string) => server.storage.state.log.filter((l) => l.startsWith(method)).length;
const offline = () => void (server.storage.state.before = async () => Promise.reject(new TypeError('Network request failed')));
const online = () => void (server.storage.state.before = async () => {});

describe('adding and uploading', () => {
  test('a photo is saved on the phone first, then uploaded, and stays as a copy', async () => {
    const { q, pay, cycle, photos } = await setup();
    const added = await q.add({ transactionId: pay.id, ...photo() });
    expect(added).toMatchObject({ transactionId: pay.id, size: 50, width: 30, height: 40 });
    expect(await photos()).toEqual([added]);
    expect(await q.uploads()).toEqual(new Map([[added.id, 'waiting']]));
    expect(onPhone()).toEqual([`${added.id}.waiting.jpg`]);
    await cycle();
    expect(onServer()).toEqual([`${added.id}.jpg`]);
    expect(server.storage.files.get(`${BUDGET}/${added.id}.jpg`)).toEqual(jpeg());
    expect(onPhone()).toEqual([`${added.id}.jpg`]);
    expect(await q.uploads()).toEqual(new Map());
    await cycle();
    expect(requests('POST')).toBe(1);
  });

  test('listeners hear of a new photo and of its upload; one that throws disturbs nobody', async () => {
    const { q, pay, cycle } = await setup();
    const heard = jest.fn();
    q.onChange(() => {
      throw new Error('x');
    });
    const off = q.onChange(heard);
    jest.spyOn(console, 'warn').mockImplementation(() => {});
    await q.add({ transactionId: pay.id, ...photo() });
    expect(heard).toHaveBeenCalledTimes(1);
    await cycle();
    expect(heard).toHaveBeenCalledTimes(2);
    off();
    await q.add({ transactionId: pay.id, ...photo() });
    expect(heard).toHaveBeenCalledTimes(2);
  });

  test('what is no photo, or too big, is said before anything is written', async () => {
    const { q, pay, photos } = await setup();
    await expect(q.add({ transactionId: pay.id, ...photo({ bytes: new Uint8Array([1, 2, 3]) }) })).rejects.toThrow(NOT_A_PHOTO);
    await expect(q.add({ transactionId: pay.id, ...photo({ bytes: jpeg(2 * 1024 * 1024 + 1) }) })).rejects.toThrow(PHOTO_TOO_BIG);
    expect([onPhone(), await photos()]).toEqual([[], []]);
  });

  test('a full disk: no row without its picture, and the payment stays', async () => {
    const { p, q, pay, photos } = await setup();
    mockPhone.state.space = 3;
    await expect(q.add({ transactionId: pay.id, ...photo() })).rejects.toThrow(PHOTO_NOT_SAVED);
    expect([onPhone(), await photos()]).toEqual([[], []]);
    expect(await p.repo.get('transactions', pay.id)).not.toBeNull();
  });

  test('a payment that went away while the photo was saved: no file is left', async () => {
    const { p, q, pay } = await setup();
    let end!: () => void;
    mockPhone.state.hold = new Promise((r) => (end = r));
    const adding = q.add({ transactionId: pay.id, ...photo() }).catch((e: Error) => e.message);
    await new Promise((r) => setTimeout(r, 20));
    await p.services.deleteTransaction(pay.id);
    end();
    expect(await adding).toBe('Transaction not found');
    expect(onPhone()).toEqual([]);
  });

  test('without an account it stays on the phone, and nothing is asked', async () => {
    const { p, pay } = await setup();
    const q = queueOf(p, { remote: null });
    const { id } = await q.add({ transactionId: pay.id, ...photo() });
    await q.run({ isFresh: true });
    expect(await q.uploads()).toEqual(new Map([[id, 'phone-only']]));
    expect(await q.picture(id)).toMatchObject({ state: 'ready' });
    expect(server.storage.state.log).toEqual([]);
  });

  test('nothing is uploaded before the budget is on the server', async () => {
    const { p, q, pay } = await setup();
    await setSetting(p.db, 'sync.budgetCreated', '0');
    await q.add({ transactionId: pay.id, ...photo() });
    await q.run();
    expect(server.storage.state.log).toEqual([]);
  });
});

describe('cut off anywhere', () => {
  test('after the server took it, before the phone knew: the next start finishes without a second copy', async () => {
    const { p, q, pay } = await setup();
    const { id } = await q.add({ transactionId: pay.id, ...photo() });
    server.storage.state.after = async () => Promise.reject(new TypeError('Network request failed'));
    await q.run();
    expect([onServer(), onPhone()]).toEqual([[`${id}.jpg`], [`${id}.waiting.jpg`]]);
    server.storage.state.after = async () => {};
    await queueOf(p).run(); // the app was closed and opened
    expect(onPhone()).toEqual([`${id}.jpg`]);
    expect(await countUnsentPhotos(p.db, BUDGET)).toBe(0);
  });

  test('two queues at once, and two runs of one: each photo is up once and none is lost', async () => {
    const { p, q, pay } = await setup();
    for (let i = 0; i < 3; i++) await q.add({ transactionId: pay.id, ...photo() });
    const other = queueOf(p);
    const run = q.run();
    expect(q.run()).toBe(run);
    await Promise.all([run, other.run()]);
    expect(onServer()).toHaveLength(3);
    expect(onPhone().filter((n) => n.includes('waiting'))).toEqual([]);
    expect(requests('POST')).toBeLessThanOrEqual(6);
  });

  test('a photo that is added during a run goes with it', async () => {
    const { q, pay } = await setup();
    await q.add({ transactionId: pay.id, ...photo() });
    let added: Promise<unknown> | null = null;
    server.storage.state.before = async () => void (await (added ??= q.add({ transactionId: pay.id, ...photo() })));
    await q.run();
    expect(onServer()).toHaveLength(2);
  });

  test('stopped in the middle of a request that never ends: it ends at once, asks nothing more, and can go on later', async () => {
    const { q, pay } = await setup();
    await q.add({ transactionId: pay.id, ...photo() });
    await q.add({ transactionId: pay.id, ...photo() });
    let end!: () => void;
    server.storage.state.before = () => new Promise((r) => (end = () => r()));
    const run = q.run();
    while (!requests('POST')) await new Promise((r) => setTimeout(r, 5));
    await q.stop();
    await run;
    expect(server.storage.state).toMatchObject({ open: 0, aborted: [expect.stringMatching(/^POST/)] });
    await q.run();
    expect(requests('POST')).toBe(1);
    online();
    q.start();
    await q.run();
    expect(onServer()).toHaveLength(2);
    end();
  });
});

test('closed between the picture and its row: the file goes after a day, not at once', async () => {
  const { q, cycle } = await setup();
  await (await openReceiptFiles(BUDGET)()).save('01900000-0000-7000-8000-00000000abcd', jpeg(), 'waiting');
  await cycle();
  expect(onPhone()).toHaveLength(1);
  clock += DAY;
  await q.run();
  expect(onPhone()).toHaveLength(1); // not after a complete sync
  await cycle();
  expect([onPhone(), requests('POST')]).toEqual([[], 0]);
});

test('the web was cut off while removing: the phone finishes it', async () => {
  const { p, q, pay, cycle, photos } = await setup();
  const { id } = await q.add({ transactionId: pay.id, ...photo() });
  await cycle();
  const [row] = await p.repo.list<BudgetSetting>('budget_settings', { key: `receipt:${id}` });
  await p.repo.upsert<BudgetSetting>('budget_settings', { id: row.id, key: row.key, value: JSON.stringify({ ...JSON.parse(row.value), removedAt: '2026-12-01T00:00:00.000Z' }) });
  await cycle();
  expect((await p.repo.getIncludingDeleted<BudgetSetting>('budget_settings', row.id))!.deleted).toBe(true);
  await cycle();
  clock += DAY;
  await cycle();
  expect([await photos(), onServer()]).toEqual([[], []]);
});

describe('a server that is not there, or says no', () => {
  test('one that never answers: at most one request is open, however often the app syncs', async () => {
    const { q, newPayment } = await setup();
    for (let i = 0; i < 5; i++) await q.add({ transactionId: (await newPayment()).id, ...photo() });
    server.storage.state.before = () => new Promise(() => {});
    jest.useFakeTimers({ doNotFake: ['setImmediate', 'nextTick', 'queueMicrotask', 'Date'] });
    for (let minute = 0; minute < 15; minute++) {
      void q.run();
      void q.picture('01900000-0000-7000-8000-00000000abcd');
      await jest.advanceTimersByTimeAsync(60_000);
      clock += 60_000;
    }
    const { open, maxOpen, aborted } = server.storage.state;
    await q.stop();
    jest.useRealTimers();
    expect(open).toBeLessThanOrEqual(1);
    expect(maxOpen).toBe(1);
    expect(aborted.length).toBeGreaterThan(5);
  });

  test('no connection: one request, then a wait that gets longer, up to an hour', async () => {
    const { p, q, pay } = await setup();
    await q.add({ transactionId: pay.id, ...photo() });
    await q.add({ transactionId: pay.id, ...photo() });
    offline();
    await q.run();
    expect(requests('POST')).toBe(1); // the other one wouldn't get through either
    await q.run();
    await q.run();
    expect(requests('POST')).toBe(2); // the first waits, so it doesn't stand before the other for ever
    for (let i = 0; i < 24 * 60; i++) {
      clock += 60_000;
      await q.run();
    }
    expect(requests('POST')).toBeLessThan(80);
    expect(requests('POST')).toBeGreaterThan(40);
    expect(await countUnsentPhotos(p.db, BUDGET)).toBe(2);
    online();
    clock += HOUR;
    await q.run();
    expect(onServer()).toHaveLength(2);
  });

  test('one that always fails does not keep the others from going up', async () => {
    const { q, pay } = await setup();
    const bad = await q.add({ transactionId: pay.id, ...photo() });
    await q.add({ transactionId: pay.id, ...photo() });
    server.storage.state.before = async (what) => (what.includes(bad.id) ? server.storage.fail(500, 'InternalError', 'x', 'x') : undefined);
    await q.run();
    expect(onServer()).toHaveLength(1);
    expect(await q.uploads()).toEqual(new Map([[bad.id, 'waiting']]));
  });

  test('refused for good: said so, kept, and not asked again for a day, also after a restart', async () => {
    const { p, q, pay, photos } = await setup();
    const { id } = await q.add({ transactionId: pay.id, ...photo() });
    server.storage.state.before = async () => server.storage.fail(403, 'AccessDenied', 'Unauthorized', 'new row violates row-level security policy');
    await q.run();
    expect(await q.uploads()).toEqual(new Map([[id, 'refused']]));
    const again = queueOf(p);
    for (let i = 0; i < 10; i++) {
      clock += HOUR;
      await again.run({ isUrgent: true });
    }
    expect(requests('POST')).toBe(1);
    expect(await photos()).toHaveLength(1);
    expect(await again.picture(id)).toMatchObject({ state: 'ready' });
    expect(await countUnsentPhotos(p.db, BUDGET)).toBe(1); // signing out would lose it
    online();
    clock += DAY;
    await again.run();
    expect([onServer(), await again.uploads()]).toEqual([[`${id}.jpg`], new Map()]);
  });

  test('the owner can ask for it again at once', async () => {
    const { q, pay } = await setup();
    const { id } = await q.add({ transactionId: pay.id, ...photo() });
    server.storage.state.before = async () => server.storage.fail(413, 'EntityTooLarge', 'Payload too large', 'x');
    await q.run();
    online();
    await q.retry(id);
    expect(onServer()).toEqual([`${id}.jpg`]);
  });

  test('an urgent run does not wait for the time of the next try', async () => {
    const { q, pay } = await setup();
    await q.add({ transactionId: pay.id, ...photo() });
    offline();
    await q.run();
    online();
    await q.run();
    expect(onServer()).toEqual([]);
    await q.run({ isUrgent: true });
    expect(onServer()).toHaveLength(1);
  });

  test('a file that was damaged on the phone is not put on the server', async () => {
    const { q, pay } = await setup();
    const { id } = await q.add({ transactionId: pay.id, ...photo() });
    mockPhone.put(`/documents/receipts/${BUDGET}_${id}.waiting.jpg`, '');
    await q.run();
    expect(server.storage.state.log).toEqual([]);
    expect(await q.uploads()).toEqual(new Map([[id, 'refused']]));
  });

  test('nothing about a photo is logged', async () => {
    const said = (['log', 'info', 'warn', 'error', 'debug'] as const).map((k) => jest.spyOn(console, k).mockImplementation(() => {}));
    const { p, q, pay } = await setup();
    const { id } = await q.add({ transactionId: pay.id, ...photo() });
    offline();
    await q.run();
    server.storage.state.before = async () => server.storage.fail(403, 'AccessDenied', 'x', `${BUDGET}/${id}`);
    clock += DAY;
    await q.run();
    mockPhone.state.isDeleteBroken = true;
    await q.remove(id);
    await p.sync();
    await q.run({ isFresh: true });
    for (const s of said) expect(s).not.toHaveBeenCalled();
  });
});

describe('looking at one', () => {
  /** A second phone with its own files. */
  async function second() {
    const first = mockPhone;
    const b = await phone(server, BUDGET);
    await b.sync();
    mockPhone = phoneFiles();
    const q = queueOf(b);
    const files = mockPhone;
    return { b, q, use: (which: 'a' | 'b') => void (mockPhone = which === 'a' ? first : files) };
  }

  test('from the phone while it waits, without the server', async () => {
    const { q, pay } = await setup();
    const { id } = await q.add({ transactionId: pay.id, ...photo() });
    offline();
    expect(await q.picture(id)).toEqual({ state: 'ready', uri: `file:///documents/receipts/${BUDGET}_${id}.waiting.jpg` });
    expect(server.storage.state.log).toEqual([]);
  });

  test('a phone that is full still shows what it has', async () => {
    const { p, q, pay, cycle } = await setup();
    const { id } = await q.add({ transactionId: pay.id, ...photo() });
    await cycle();
    p.sqlite.exec(`create trigger full before insert on settings begin select raise(fail, 'database or disk is full'); end`);
    expect(await q.picture(id)).toMatchObject({ state: 'ready' });
    await openReceiptFiles(BUDGET)().then((f) => f.delete(id));
    expect(await q.picture(id)).toMatchObject({ state: 'ready' }); // fetched, and its file fitted
  });

  test('on another phone: not there yet, then there, asked for once', async () => {
    const { p, q, pay, cycle } = await setup();
    const { id } = await q.add({ transactionId: pay.id, ...photo() });
    await p.sync(); // the row is there before the picture
    const { q: other, use } = await second();
    expect(await other.picture(id)).toEqual({ state: 'missing' });
    expect(await other.picture(id)).toEqual({ state: 'missing' });
    expect(requests('GET')).toBe(1); // a screen that asks in a loop doesn't reach the server
    use('a');
    await cycle();
    use('b');
    clock += 60_000;
    const uri = `file:///documents/receipts/${BUDGET}_${id}.jpg`;
    expect(await Promise.all([other.picture(id), other.picture(id)])).toEqual([{ state: 'ready', uri }, { state: 'ready', uri }]);
    expect(await other.picture(id)).toEqual({ state: 'ready', uri });
    expect(requests('GET')).toBe(2);
    expect(await other.uploads()).toEqual(new Map());
    await other.run();
    expect(requests('POST')).toBe(1); // what was downloaded isn't uploaded
  });

  test('no connection is not the same as gone', async () => {
    const { p, q, pay, cycle } = await setup();
    const { id } = await q.add({ transactionId: pay.id, ...photo() });
    await cycle();
    await p.sync();
    const { q: other } = await second();
    offline();
    expect(await other.picture(id)).toEqual({ state: 'unreachable' });
    expect(await other.picture('../../budget')).toEqual({ state: 'missing' });
    expect(requests('GET')).toBe(1);
  });

  test('one that arrives after signing out is not kept', async () => {
    const { q, pay, cycle } = await setup();
    const { id } = await q.add({ transactionId: pay.id, ...photo() });
    await cycle();
    const { q: other } = await second();
    let end!: () => void;
    server.storage.state.before = () => new Promise((r) => (end = () => r()));
    const looking = other.picture(id);
    while (!end) await new Promise((r) => setTimeout(r, 5));
    await other.stop();
    expect(await deleteReceiptFiles()).toBe(true);
    end();
    expect(await looking).toEqual({ state: 'unreachable' });
    await new Promise((r) => setTimeout(r, 30));
    expect(onPhone()).toEqual([]);
  });

  test('the copies take up to 100 MB: the ones not looked at for longest go, never one that waits', async () => {
    const { p, q, pay, newPayment, cycle } = await setup();
    const small = queueOf(p, { cacheBytes: 120 });
    const [a, b] = [await q.add({ transactionId: pay.id, ...photo() }), await q.add({ transactionId: pay.id, ...photo() })];
    await cycle(small);
    expect(onPhone()).toHaveLength(2);
    clock += 2 * HOUR;
    await small.picture(a.id); // looked at later than b
    offline();
    const waiting = [];
    for (let i = 0; i < 3; i++) waiting.push(await q.add({ transactionId: (await newPayment()).id, ...photo() }));
    await small.run();
    expect(onPhone()).toHaveLength(5); // 150 bytes wait; they don't count
    online();
    clock += DAY;
    await small.run();
    expect(onServer()).toHaveLength(5);
    expect(onPhone()).toHaveLength(2);
    expect(onPhone()).toContain(`${a.id}.jpg`);
    // It comes back when it is wanted, and stays though it is the newest of too many.
    expect(await small.picture(b.id)).toMatchObject({ state: 'ready' });
    expect(onPhone()).toHaveLength(2);
    expect(onPhone()).toContain(`${b.id}.jpg`);
    expect(waiting).toHaveLength(3);
    // Even when it alone is too much.
    const tiny = queueOf(p, { cacheBytes: 10 });
    await tiny.run();
    expect(onPhone()).toEqual([]);
    expect(await tiny.picture(b.id)).toMatchObject({ state: 'ready' });
  });
});

describe('removing', () => {
  const uploaded = async () => {
    const s = await setup();
    const { id } = await s.q.add({ transactionId: s.pay.id, ...photo() });
    await s.cycle();
    return { ...s, id };
  };

  test('the row at once, the picture a day later, once', async () => {
    const { q, id, cycle, photos } = await uploaded();
    await q.remove(id);
    expect(await photos()).toEqual([]);
    await cycle();
    clock += DAY - 1000;
    await cycle();
    expect([onServer(), requests('DELETE')]).toEqual([[`${id}.jpg`], 0]);
    clock += 1000;
    await cycle();
    expect([onServer(), onPhone(), requests('DELETE')]).toEqual([[], [], 1]);
    clock += DAY;
    await cycle();
    expect(requests('DELETE')).toBe(1);
  });

  test('undone in time: it is never deleted. Removed again, the time begins again', async () => {
    const { q, id, cycle, photos } = await uploaded();
    await q.remove(id);
    await cycle();
    await q.undoRemove(id);
    expect(await photos()).toHaveLength(1);
    clock += 3 * DAY;
    await cycle();
    await q.remove(id);
    await cycle();
    expect(requests('DELETE')).toBe(0);
    clock += DAY;
    await cycle();
    expect(onServer()).toEqual([]);
  });

  test('undone on another phone: this one asks the server for the rows first', async () => {
    const { p, q, id, cycle, photos } = await uploaded();
    await q.remove(id);
    await cycle();
    const b = await phone(server, BUDGET);
    await b.sync();
    await queueOf(b).undoRemove(id);
    await b.sync();
    clock += 2 * DAY;
    await q.run(); // not after a sync that got everything
    server.net.pullsLeft = 3;
    expect(await p.sync()).toMatchObject({ status: 'offline' });
    await q.run({ isFresh: false });
    expect(requests('DELETE')).toBe(0);
    server.net.pullsLeft = Infinity;
    await cycle();
    expect(await photos()).toHaveLength(1);
    expect(onServer()).toEqual([`${id}.jpg`]);
  });

  test('removed on another phone or on the web: any phone deletes the picture', async () => {
    const { p, q, id, cycle } = await uploaded();
    await q.remove(id);
    await p.sync();
    const b = await phone(server, BUDGET);
    await b.sync();
    const other = queueOf(b);
    await other.run({ isFresh: true });
    clock += DAY;
    await other.run({ isFresh: true });
    expect(onServer()).toEqual([]);
    await cycle(); // the first one begins to count, and finds nothing later
    clock += DAY;
    await cycle();
    expect(requests('DELETE')).toBe(2);
  });

  test('a clock that is wrong elsewhere does not shorten the time', async () => {
    const { q, id, cycle } = await uploaded();
    jest.useFakeTimers({ doNotFake: ['setTimeout', 'setImmediate', 'nextTick', 'queueMicrotask', 'performance'], now: Date.now() - 30 * DAY });
    await q.remove(id);
    jest.useRealTimers();
    await cycle();
    clock += DAY / 2;
    await cycle();
    expect(requests('DELETE')).toBe(0);
  });

  test('a payment deleted before its photo was uploaded: it never goes up, and leaves the phone after the time', async () => {
    const { p, q, pay, cycle } = await setup();
    const { id } = await q.add({ transactionId: pay.id, ...photo() });
    await p.services.deleteTransaction(pay.id);
    await cycle();
    expect(onPhone()).toEqual([`${id}.waiting.jpg`]);
    expect(await countUnsentPhotos(p.db, BUDGET)).toBe(0); // nothing that anybody would miss
    clock += DAY;
    await cycle();
    expect([requests('POST'), onServer(), onPhone()]).toEqual([0, [], []]);
  });

  test('a payment deleted on another phone, which did not know of the photo: not uploaded, not deleted', async () => {
    const { p, q, pay, cycle, photos } = await setup();
    const b = await phone(server, BUDGET);
    await b.sync();
    await b.services.deleteTransaction(pay.id);
    await b.sync();
    await q.add({ transactionId: pay.id, ...photo() });
    await cycle();
    clock += 2 * DAY;
    await cycle();
    expect([requests('POST'), requests('DELETE'), onPhone().length, (await photos()).length]).toEqual([0, 0, 1, 1]);
    expect(await countUnsentPhotos(p.db, BUDGET)).toBe(0);
  });

  test('removed while its upload runs: it goes from the server as well', async () => {
    const { q, pay, cycle } = await setup();
    const { id } = await q.add({ transactionId: pay.id, ...photo() });
    server.storage.state.before = async (what) => void (what.startsWith('POST') && (await q.remove(id)));
    await cycle();
    expect(onServer()).toEqual([`${id}.jpg`]);
    await cycle();
    clock += DAY;
    await cycle();
    expect([onServer(), onPhone()]).toEqual([[], []]);
  });

  test('a server that cannot delete now is asked again later, not in a loop', async () => {
    const { q, id, cycle } = await uploaded();
    await q.remove(id);
    await cycle();
    clock += DAY;
    offline();
    for (let i = 0; i < 5; i++) await cycle();
    expect(requests('DELETE')).toBe(1);
    online();
    clock += HOUR;
    await cycle();
    expect(onServer()).toEqual([]);
  });

  test('given back while the deletion is under way: it stays on the phone and goes up again', async () => {
    const { q, id, cycle, photos } = await uploaded();
    await q.remove(id);
    await cycle();
    clock += DAY;
    server.storage.state.before = async (what) => void (what.startsWith('DELETE') && (await q.undoRemove(id)));
    await cycle();
    online();
    expect(await photos()).toHaveLength(1);
    await cycle();
    expect([onServer(), onPhone()]).toEqual([[`${id}.jpg`], [`${id}.jpg`]]);
  });

  test('a deletion whose answer was lost, then a backup restored: the last copy is not taken for uploaded', async () => {
    const { p, q, id, cycle, newPayment } = await uploaded();
    const small = queueOf(p, { cacheBytes: 60 });
    const backup = await readBudget(p.db, BUDGET);
    await q.remove(id);
    await cycle(small);
    clock += DAY;
    server.storage.state.after = async (what) => (what.startsWith('DELETE') ? Promise.reject(new TypeError('Network request failed')) : undefined);
    await cycle(small);
    expect([onServer(), onPhone()]).toEqual([[], [`${id}.waiting.jpg`]]); // kept until the deletion is certain
    server.storage.state.after = async () => {};
    await replaceBudget(p.db, BUDGET, await readBudget(p.db, BUDGET), backup);
    expect(await countUnsentPhotos(p.db, BUDGET)).toBe(1);
    await cycle(small);
    expect(onServer()).toEqual([`${id}.jpg`]);
    await small.add({ transactionId: (await newPayment()).id, ...photo() });
    await cycle(small);
    expect(onServer()).toHaveLength(2);
  });

  test('a deletion whose answer was lost for days keeps the copy until it is certain', async () => {
    const { q, id, cycle } = await uploaded();
    await q.remove(id);
    await cycle();
    server.storage.state.before = async (what) => (what.startsWith('DELETE') ? Promise.reject(new TypeError('Network request failed')) : undefined);
    for (let i = 0; i < 4; i++) {
      clock += DAY;
      await cycle();
    }
    expect(onPhone()).toEqual([`${id}.waiting.jpg`]);
    online();
    clock += HOUR;
    await cycle();
    expect([onServer(), onPhone(), requests('POST')]).toEqual([[], [], 1]);
  });

  test('changes that wait to be sent hold a deletion back', async () => {
    const { p, q, id, cycle, newPayment } = await uploaded();
    await q.remove(id);
    await cycle();
    clock += DAY;
    await newPayment();
    await q.run({ isFresh: true });
    expect(requests('DELETE')).toBe(0);
    await p.sync();
    await q.run({ isFresh: true });
    expect(requests('DELETE')).toBe(1);
  });
});

describe('a restore', () => {
  test('of a budget from before the photo: the picture stays on the server and the phone, and is there when it is restored back', async () => {
    const { p, q, pay, cycle, photos } = await setup();
    const before = await readBudget(p.db, BUDGET);
    const sent = await q.add({ transactionId: pay.id, ...photo() });
    await cycle();
    offline();
    const waiting = await q.add({ transactionId: pay.id, ...photo() });
    const after = await readBudget(p.db, BUDGET);
    await replaceBudget(p.db, BUDGET, after, before);
    online();
    expect(await photos()).toEqual([]);
    await cycle();
    clock += DAY - HOUR;
    await cycle();
    expect(requests('DELETE')).toBe(0);
    expect(onServer()).toEqual([`${sent.id}.jpg`]);
    expect(onPhone()).toContain(`${waiting.id}.waiting.jpg`);
    await replaceBudget(p.db, BUDGET, await readBudget(p.db, BUDGET), after);
    await cycle();
    expect(await photos()).toHaveLength(2);
    expect(onServer()).toHaveLength(2);
  });

  test('waiting photos that it took away leave the phone after a day, counted from then and only after a complete sync', async () => {
    const { p, q, pay, cycle, photos } = await setup();
    const before = await readBudget(p.db, BUDGET);
    const sent = await q.add({ transactionId: pay.id, ...photo() });
    await cycle();
    offline();
    const { id } = await q.add({ transactionId: pay.id, ...photo() });
    clock += 9 * DAY; // old already
    await replaceBudget(p.db, BUDGET, await readBudget(p.db, BUDGET), before);
    online();
    await cycle();
    clock += DAY - 1000;
    await cycle();
    expect(onPhone()).toContain(`${id}.waiting.jpg`);
    clock += 1000;
    await q.run();
    await p.services.addTransaction({ accountId: pay.accountId, date: '2026-12-02', amount: -1 });
    await q.run({ isFresh: true });
    expect(onPhone()).toContain(`${id}.waiting.jpg`);
    await cycle();
    expect(onPhone()).toEqual([`${sent.id}.jpg`]);
    expect([requests('DELETE'), await photos()]).toEqual([0, []]);
  });

  test('restored back in between, the day begins again', async () => {
    const { p, q, pay, cycle } = await setup();
    const before = await readBudget(p.db, BUDGET);
    server.storage.state.before = async () => server.storage.fail(403, 'AccessDenied', 'x', 'x');
    const { id } = await q.add({ transactionId: pay.id, ...photo() });
    const after = await readBudget(p.db, BUDGET);
    await replaceBudget(p.db, BUDGET, after, before);
    await cycle();
    clock += DAY / 2;
    await replaceBudget(p.db, BUDGET, await readBudget(p.db, BUDGET), after);
    await cycle();
    await replaceBudget(p.db, BUDGET, await readBudget(p.db, BUDGET), before);
    clock += DAY / 2;
    await cycle();
    expect(onPhone()).toEqual([`${id}.waiting.jpg`]);
  });

  test('of a backup that still has a removed photo: in time it is kept, later it is missing, and can be removed', async () => {
    const { p, q, pay, cycle, photos } = await setup();
    const [a, b] = [await q.add({ transactionId: pay.id, ...photo() }), await q.add({ transactionId: pay.id, ...photo() })];
    await cycle();
    const backup = await readBudget(p.db, BUDGET);
    await q.remove(a.id);
    await cycle();
    await replaceBudget(p.db, BUDGET, await readBudget(p.db, BUDGET), backup);
    clock += 2 * DAY;
    await cycle();
    expect(onServer()).toHaveLength(2);
    await q.remove(b.id);
    await cycle();
    clock += DAY;
    await cycle();
    await replaceBudget(p.db, BUDGET, await readBudget(p.db, BUDGET), backup);
    await cycle();
    expect(await photos()).toHaveLength(2);
    expect(await q.picture(b.id)).toEqual({ state: 'missing' });
    await q.remove(b.id);
    expect(await photos()).toHaveLength(1);
  });

  test('an empty budget, or rows that did not arrive, delete nothing', async () => {
    const { q, pay, cycle } = await setup();
    await q.add({ transactionId: pay.id, ...photo() });
    await cycle();
    const empty = await phone(server, BUDGET); // a new phone, before its first sync
    const other = queueOf(empty);
    await other.run({ isFresh: true });
    clock += 9 * DAY;
    await other.run({ isFresh: true });
    expect([onServer().length, onPhone().length, requests('DELETE')]).toEqual([1, 1, 0]);
  });
});
