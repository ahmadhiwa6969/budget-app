// Every message in this file is invented. None of them shows how a real payment app writes.
import Database from 'better-sqlite3';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

const mockDevice: { path: string; refuses: string | null } = { path: '', refuses: null };
let mockConnection: any = null;
// The device's driver over better-sqlite3 and a real file. As in expo-sqlite, every open gives a new object over the
// one connection of that path (SQLiteModule.kt, openConnection).
jest.mock('expo-sqlite', () => ({
  openDatabaseSync: () => {
    if (!mockConnection?.open) mockConnection = new (jest.requireActual('better-sqlite3'))(mockDevice.path);
    const connection = mockConnection;
    return {
      databasePath: mockDevice.path,
      prepare: (source: string) => connection.prepare(source),
      close: () => connection.close(),
      execSync: (source: string) => {
        if (mockDevice.refuses && source.includes(mockDevice.refuses)) throw new Error('refused');
        connection.exec(source);
      },
    };
  },
  deleteDatabaseAsync: jest.fn(async () => {}),
}));
jest.mock('drizzle-orm/expo-sqlite', () => ({ drizzle: (client: unknown) => jest.requireActual('drizzle-orm/better-sqlite3').drizzle(client) }));

import { captureStore } from '../../src/data/captureStore';
import { openDeviceDatabase } from '../../src/data/deviceDb';
import { createSqliteRepository, getSetting, runTx, setSetting } from '../../src/data/sqliteRepository';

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

describe('the app and the widget task each open the database', () => {
  const pause = () => new Promise((r) => setTimeout(r, 5));
  const account = (name: string) => ({ name, type: 'cash', currency: 'IQD', closed: false, sort: 0, icon: null }) as any;

  test('their transactions take turns, and neither undoes what the other wrote', async () => {
    const app = await openDeviceDatabase();
    const task = await openDeviceDatabase();
    expect(task.$client).not.toBe(app.$client);
    // A long run in the app, with pauses, that fails in the end.
    const run = runTx(app, async () => {
      await (app as any).run("insert into settings (key, value) values ('app', '1')");
      await pause();
      throw new Error('stopped');
    });
    const repo = createSqliteRepository(task, 'b1');
    await Promise.all([
      expect(run).rejects.toThrow('stopped'),
      setSetting(task, 'task', '1'),
      repo.transaction(async (tx) => {
        await tx.upsert('accounts', account('A'));
        await pause();
        await tx.upsert('accounts', account('B'));
      }),
    ]);
    expect(await getSetting(app, 'app')).toBeNull();
    expect(await getSetting(app, 'task')).toBe('1');
    expect(await repo.list('accounts')).toHaveLength(2);
    (app.$client as any).close();
  });

  test('one can open it while the other is writing', async () => {
    const app = await openDeviceDatabase();
    const run = runTx(app, async () => {
      await (app as any).run("insert into settings (key, value) values ('app', '1')");
      await pause();
    });
    const task = await openDeviceDatabase();
    await run;
    expect(await getSetting(task, 'app')).toBe('1');
    (app.$client as any).close();
  });
});
