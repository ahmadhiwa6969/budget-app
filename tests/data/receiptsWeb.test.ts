/**
 * @jest-environment node
 */
import { createMemoryRepository } from '../../src/data/memoryRepository';
import { NOT_A_PHOTO } from '../../src/data/receiptStore';
import { supabaseReceipts } from '../../src/data/receiptRemote';
import { createWebReceipts, PHOTO_NOT_SENT, PHOTO_NOT_TAKEN, WEB_PICTURES } from '../../src/data/receiptsWeb';
import { createServices } from '../../src/data/services';
import { parseReceipts, RECEIPT_LIMIT_REACHED } from '../../src/domain/receipts';
import type { BudgetSetting } from '../../src/domain/types';
import { BUDGET } from '../support/fullBudget';
import { type PgServer, pgServer, USER } from '../support/pgServer';

const ID = '01900000-0000-7000-8000-000000000001';
const JPEG = new Uint8Array([0xff, 0xd8, 0xff, 1]);
// The ones of a browser, instead of React Native's.
Object.assign(globalThis, { Blob: jest.requireActual('buffer').Blob, URL: jest.requireActual('url').URL });
let server: PgServer;
beforeAll(async () => void (server = await pgServer()), 60_000);
beforeEach(async () => {
  await server.restart();
  await server.client.rpc('create_budget', { p_id: BUDGET, p_name: 'Home' });
}, 20_000);
afterEach(() => jest.restoreAllMocks());
afterAll(() => server.close());

async function setup(isFake = false) {
  const repo = createMemoryRepository(BUDGET);
  const s = createServices(repo, () => 1);
  await s.seedBudget('Home', ['Groceries']);
  const cash = await s.createAccount({ name: 'Cash', type: 'cash', currency: 'IQD', startingBalance: 0 });
  const pay = await s.addTransaction({ accountId: cash.id, date: '2026-12-01', amount: -5 });
  const store = createWebReceipts({ repo, remote: isFake ? null : supabaseReceipts(server.client, BUDGET, USER) });
  const photos = async () => parseReceipts(await repo.list<BudgetSetting>('budget_settings'));
  return { repo, store, photos, photo: { transactionId: pay.id, bytes: JPEG, width: 3, height: 4 } };
}

test('the picture goes up first, then the row; it shows without asking for it again', async () => {
  const { store, photo, photos } = await setup();
  server.storage.state.before = async () => expect(await photos()).toEqual([]);
  const saved = await store.add(photo);
  expect(await photos()).toEqual([saved]);
  expect([...server.storage.files.keys()]).toEqual([`${BUDGET}/${saved.id}.jpg`]);
  expect(await store.picture(saved.id)).toMatchObject({ state: 'ready', uri: expect.stringMatching(/^blob:/) });
  expect(server.storage.state.log).toHaveLength(1);
  expect(await store.uploads()).toEqual(new Map());
});

test('no connection: no row, words for the owner, and the same photo again is one', async () => {
  const { store, photo, photos } = await setup();
  server.storage.state.after = async () => Promise.reject(new TypeError('Failed to fetch'));
  await expect(store.add({ ...photo, id: ID })).rejects.toThrow(new Error(PHOTO_NOT_SENT));
  expect(await photos()).toEqual([]);
  server.storage.state.after = async () => {};
  await store.add({ ...photo, id: ID });
  await store.add({ ...photo, id: ID });
  expect(await photos()).toHaveLength(1);
  expect(server.storage.files.size).toBe(1);
});

test('the server says no', async () => {
  const { store, photo, photos } = await setup();
  server.storage.state.before = async () => server.storage.fail(403, 'AccessDenied', 'x', 'x');
  await expect(store.add(photo)).rejects.toThrow(new Error(PHOTO_NOT_TAKEN));
  expect(await photos()).toEqual([]);
});

test('what can’t be added is not uploaded', async () => {
  const { store, photo } = await setup();
  await expect(store.add({ ...photo, bytes: new Uint8Array([1, 2, 3]) })).rejects.toThrow(NOT_A_PHOTO);
  await expect(store.add({ ...photo, transactionId: 'x' })).rejects.toThrow('Transaction not found');
  for (let i = 0; i < 3; i++) await store.add(photo);
  await expect(store.add(photo)).rejects.toThrow(RECEIPT_LIMIT_REACHED);
  expect(server.storage.files.size).toBe(3);
});

test('a size with a fraction, as a canvas gives it, is rounded; one that is none is refused before the upload', async () => {
  const { store, photo } = await setup();
  expect(await store.add({ ...photo, width: 1066.67 })).toMatchObject({ width: 1067 });
  await expect(store.add({ ...photo, width: NaN })).rejects.toThrow(NOT_A_PHOTO);
  await expect(store.add({ ...photo, id: '../x' })).rejects.toThrow(NOT_A_PHOTO);
  expect(server.storage.files.size).toBe(1);
});

test('the pictures that were not looked at for longest are given back to the browser, and fetched again when wanted', async () => {
  const { store } = await setup();
  const n = (i: number) => ID.replace(/1$/, i.toString(16));
  const revoke = jest.spyOn(URL, 'revokeObjectURL');
  for (let i = 1; i <= WEB_PICTURES + 1; i++) await supabaseReceipts(server.client, BUDGET, USER).upload(n(i), JPEG);
  for (let i = 1; i <= WEB_PICTURES; i++) await store.picture(n(i));
  const first = await store.picture(n(1));
  expect(revoke).not.toHaveBeenCalled();
  await store.picture(n(WEB_PICTURES + 1));
  expect(revoke).toHaveBeenCalledTimes(1);
  server.storage.state.log = [];
  expect(await store.picture(n(1))).toEqual(first);
  expect(server.storage.state.log).toEqual([]);
  expect(await store.picture(n(2))).toMatchObject({ state: 'ready' });
  expect(server.storage.state.log).toHaveLength(1);
});

test('stopping ends the request that is under way', async () => {
  const { store, photo } = await setup();
  server.storage.state.before = () => new Promise(() => {});
  const adding = store.add(photo).catch((e: Error) => e.message);
  while (!server.storage.state.open) await new Promise((r) => setTimeout(r, 2));
  await store.stop();
  expect(await adding).toBe(PHOTO_NOT_SENT);
  expect(server.storage.state.aborted).toHaveLength(1);
});

test('removing takes the row and leaves the picture to a phone, so that it can be undone', async () => {
  const { store, photo, photos } = await setup();
  const { id } = await store.add(photo);
  await store.remove(id);
  expect(await photos()).toEqual([]);
  expect(server.storage.files.size).toBe(1);
  await store.undoRemove(id);
  expect(await photos()).toHaveLength(1);
});

test('one from a phone is fetched once; missing and unreachable are told apart, and not asked for in a loop', async () => {
  const { store } = await setup();
  await supabaseReceipts(server.client, BUDGET, USER).upload(ID, JPEG);
  server.storage.state.log = [];
  const [a, b] = await Promise.all([store.picture(ID), store.picture(ID)]);
  expect(a).toMatchObject({ state: 'ready' });
  expect(await store.picture(ID)).toEqual(b);
  expect(server.storage.state.log).toHaveLength(1);
  const other = ID.replace(/1$/, '2');
  expect(await store.picture(other)).toEqual({ state: 'missing' });
  expect(await store.picture(other)).toEqual({ state: 'missing' });
  expect(server.storage.state.log).toHaveLength(2);
  server.storage.state.before = async () => Promise.reject(new TypeError('x'));
  expect(await store.picture(ID.replace(/1$/, '3'))).toEqual({ state: 'unreachable' });
  expect(await store.picture('../x')).toEqual({ state: 'missing' });
});

test('stopping gives the pictures back to the browser, also one that arrives later', async () => {
  const { store, photo } = await setup();
  const revoke = jest.spyOn(URL, 'revokeObjectURL');
  const { id } = await store.add(photo);
  await store.picture(id);
  await store.stop();
  expect(revoke).toHaveBeenCalledTimes(1);
  expect(await store.picture(id)).toEqual({ state: 'unreachable' });
});

test('the build for tests has no server: pictures are kept in memory', async () => {
  const { store, photo, photos } = await setup(true);
  const { id } = await store.add(photo);
  expect(await photos()).toHaveLength(1);
  expect(await store.picture(id)).toMatchObject({ state: 'ready' });
  expect(await store.picture(ID)).toEqual({ state: 'missing' });
  for (let i = 0; i <= WEB_PICTURES; i++) {
    const other = await store.add({ ...photo, id: ID.replace(/1$/, i.toString(16)) });
    await store.remove(other.id);
  }
  expect(await store.picture(id)).toMatchObject({ state: 'ready' }); // there is no other copy
  expect(server.storage.state.log).toEqual([]);
});
