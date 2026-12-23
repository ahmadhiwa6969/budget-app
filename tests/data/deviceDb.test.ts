// Every message in this file is invented. None of them shows how a real payment app writes.
import Database from 'better-sqlite3';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

const mockDevice: { path: string; refuses: string | null } = { path: '', refuses: null };
// The device's driver over better-sqlite3 and a real file.
jest.mock('expo-sqlite', () => ({
  openDatabaseSync: () => {
    const client = new (jest.requireActual('better-sqlite3'))(mockDevice.path);
    client.execSync = (source: string) => {
      if (mockDevice.refuses && source.includes(mockDevice.refuses)) throw new Error('refused');
      client.exec(source);
    };
    return client;
  },
  deleteDatabaseAsync: jest.fn(async () => {}),
}));
jest.mock('drizzle-orm/expo-sqlite', () => ({ drizzle: (client: unknown) => jest.requireActual('drizzle-orm/better-sqlite3').drizzle(client) }));

import { captureStore } from '../../src/data/captureStore';
import { openDeviceDatabase } from '../../src/data/deviceDb';
import { getSetting, setSetting } from '../../src/data/sqliteRepository';

const SECRET = 'Zagros Test Shop took 7,250 IQD';
let dir: string;
beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), 'device-db-'));
  mockDevice.path = join(dir, 'budget.db');
  mockDevice.refuses = null;
});
afterEach(() => rmSync(dir, { recursive: true, force: true }));

const item = {
  id: 'i1', pkg: 'test.pay', postedAt: 1, text: SECRET, status: 'check', reason: null, detail: null,
  signedAmount: null, currency: null, transactionId: null, keepBoth: false,
} as const;

test('erased message text is gone from the database file', async () => {
  const db = await openDeviceDatabase();
  const store = captureStore(db);
  await store.addItem(item);
  await store.addItem({ ...item, id: 'i2', text: SECRET.replace('Zagros', 'Halgurd') });
  expect(readFileSync(mockDevice.path).includes('Zagros Test Shop')).toBe(true);
  await store.updateItem('i1', { text: null });
  expect(readFileSync(mockDevice.path).includes('Zagros Test Shop')).toBe(false);
  expect(readFileSync(mockDevice.path).includes('Halgurd Test Shop')).toBe(true);
  await store.clear();
  expect(readFileSync(mockDevice.path).includes('Test Shop')).toBe(false);
  (db.$client as unknown as Database.Database).close();
});

test('the database still opens when the pragma is refused', async () => {
  mockDevice.refuses = 'secure_delete';
  const warn = jest.spyOn(console, 'warn').mockImplementation(() => {});
  const db = await openDeviceDatabase();
  await setSetting(db, 'k', 'v');
  expect(await getSetting(db, 'k')).toBe('v');
  expect(warn).toHaveBeenCalledTimes(1);
  warn.mockRestore();
  (db.$client as unknown as Database.Database).close();
});
