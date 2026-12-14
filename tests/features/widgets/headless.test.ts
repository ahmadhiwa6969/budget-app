import { createMemoryRepository } from '../../../src/data/memoryRepository';
import { createServices } from '../../../src/data/services';
import { createSqliteRepository, setSetting } from '../../../src/data/sqliteRepository';
import { today } from '../../../src/data/serviceUtils';
import { shiftDays } from '../../../src/domain/schedule';
import type { Account, Category, ScheduledTransaction, Transaction } from '../../../src/domain/types';
import { testDeviceDb } from '../../support/sessionFakes';

let mockQueue: any[] = [];
const mockCompleted: any[] = [];
const mockSnapshots: any[] = [];
jest.mock('../../../src/platform/widgets', () => ({
  widgetsAvailable: true,
  takePending: jest.fn(async () => {
    const q = mockQueue;
    mockQueue = [];
    return q;
  }),
  completeEntries: jest.fn(async (r: any[]) => void mockCompleted.push(...r)),
  setSnapshot: jest.fn(async (s: any) => void mockSnapshots.push(s)),
  clearAll: jest.fn(async () => {}),
  logSaveEvent: jest.fn(async (stage: string) => void mockLog.push(stage)),
  markStalled: jest.fn(async () => void mockStalled.push(true)),
}));
const mockLog: string[] = [];
const mockStalled: boolean[] = [];
const mockDriver: { current: any } = { current: null };
jest.mock('../../../src/data/deviceDb', () => ({
  get deviceDbDriver() {
    return mockDriver.current;
  },
}));

import { bootstrapTarget, runWidgetSave, widgetSaveTask } from '../../../src/features/widgets/headless';
import { registerLiveTarget } from '../../../src/features/widgets/liveTarget';

const DATE = '2026-12-11';
const getRate = (c: string) => (c === 'IQD' ? 1000 : 1_310_000);
const entry = (budgetId: string, accountId: string, categoryId: string, clientId = 'e1') => ({
  clientId, budgetId, kind: 'expense', amount: 5_000, accountId, categoryId, date: DATE,
});

async function seed(repo: any) {
  const services = createServices(repo, getRate as any);
  await services.seedBudget('Home', ['Groceries']);
  const acc = await services.createAccount({ name: 'Cash', type: 'cash', currency: 'IQD', startingBalance: 0 });
  const cats = await repo.list('categories') as Category[];
  return { services, acc, food: cats.find((c) => c.name === 'Groceries')!.id };
}

beforeEach(() => {
  mockQueue = [];
  mockCompleted.length = 0;
  mockSnapshots.length = 0;
  mockLog.length = 0;
  mockStalled.length = 0;
  registerLiveTarget(null);
  mockDriver.current = null;
});

describe('runWidgetSave', () => {
  test('closes the bootstrapped db after the run, never the live one', async () => {
    const closeAsync = jest.fn(async () => {});
    const driver = testDeviceDb({ 'budget.id': 'b1' }, async (db) => {
      await seed(createSqliteRepository(db, 'b1'));
    });
    const db = await driver.open();
    (db as any).$client = { closeAsync };
    mockDriver.current = { open: jest.fn(async () => db), destroy: jest.fn() };
    await runWidgetSave();
    expect(closeAsync).toHaveBeenCalledTimes(1);

    const repo = createMemoryRepository('b1');
    const { services } = await seed(repo);
    registerLiveTarget({ repo, services, budgetId: 'b1', getRate: getRate as any, db: db as any });
    await runWidgetSave();
    expect(closeAsync).toHaveBeenCalledTimes(1); // the live run left it open
  });

  test('a close error is logged and swallowed', async () => {
    const warn = jest.spyOn(console, 'warn').mockImplementation(() => {});
    const driver = testDeviceDb({ 'budget.id': 'b1' });
    const db = await driver.open();
    (db as any).$client = { closeAsync: jest.fn(async () => { throw new Error('boom'); }) };
    mockDriver.current = { open: jest.fn(async () => db), destroy: jest.fn() };
    await expect(runWidgetSave()).resolves.toEqual([]);
    expect(warn).toHaveBeenCalled();
    warn.mockRestore();
  });

  test('uses the live target when registered (no DB open)', async () => {
    const repo = createMemoryRepository('b1');
    const { services, acc, food } = await seed(repo);
    mockDriver.current = { open: jest.fn(async () => { throw new Error('should not open'); }) };
    registerLiveTarget({ repo, services, budgetId: 'b1', getRate: getRate as any, db: null });
    mockQueue = [entry('b1', acc.id, food)];
    await runWidgetSave();
    expect(mockDriver.current.open).not.toHaveBeenCalled();
    expect(mockCompleted).toEqual([{ clientId: 'e1', ok: true, label: 'IQD 5,000 · Groceries' }]);
    expect(await repo.list<Transaction>('transactions')).toHaveLength(1);
    expect(mockSnapshots).toHaveLength(1);
    expect(mockSnapshots[0]).toMatchObject({ ready: true, budgetId: 'b1' });
  });

  test('bootstraps from the device DB when no live target; entries are applied once even if the task runs twice', async () => {
    const driver = testDeviceDb({ 'budget.id': 'b1' }, async (db) => {
      await seed(createSqliteRepository(db, 'b1'));
    });
    const first = await driver.open();
    mockDriver.current = { open: jest.fn(async () => first), destroy: jest.fn() }; // one file, reopened per run
    const probe = await bootstrapTarget(mockDriver.current);
    const acc = (await probe!.repo.list<Account>('accounts'))[0];
    const food = (await probe!.repo.list<Category>('categories')).find((c) => c.name === 'Groceries')!.id;
    const e = entry('b1', acc.id, food);
    mockQueue = [e];
    await Promise.all([runWidgetSave(), runWidgetSave()]);
    mockQueue = [e]; // the same entry delivered again
    await runWidgetSave();
    expect(mockCompleted.map((r) => r.ok)).toEqual([true, true]);
    const rows = await createSqliteRepository(first, 'b1').list<Transaction>('transactions');
    expect(rows).toHaveLength(1);
    expect(mockSnapshots.at(-1)).toMatchObject({ budgetId: 'b1', ready: true });
  });

  test('bootstrapped run also enters due scheduled rows', async () => {
    const yesterday = shiftDays(today(), -1);
    const driver = testDeviceDb({ 'budget.id': 'b1' }, async (db) => {
      const repo = createSqliteRepository(db, 'b1');
      const { acc } = await seed(repo);
      await repo.upsert<ScheduledTransaction>('scheduled_transactions', {
        accountId: acc.id, transferAccountId: null, categoryId: null, payeeId: null, name: 'Gym', amount: -7_000,
        rule: { freq: 'week', every: 1 }, anchorDay: Number(yesterday.slice(8, 10)), startDate: yesterday, endDate: null,
        maxCount: null, enteredCount: 0, nextDate: yesterday, remind: false,
      } as any);
    });
    const db = await driver.open();
    mockDriver.current = { open: jest.fn(async () => db), destroy: jest.fn() };
    await runWidgetSave(); // no widget entries queued: the task still enters what is due
    const rows = (await createSqliteRepository(db, 'b1').list<Transaction>('transactions')).filter((t) => t.name === 'Gym');
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({ date: yesterday, amount: -7_000, approved: false });
    expect(mockSnapshots).toHaveLength(1);
  });

  test('a live drain does not auto-enter (the mounted app does, after its sync)', async () => {
    const repo = createMemoryRepository('b1');
    const { services, acc, food } = await seed(repo);
    await repo.upsert<ScheduledTransaction>('scheduled_transactions', {
      accountId: acc.id, transferAccountId: null, categoryId: null, payeeId: null, name: 'Gym', amount: -7_000,
      rule: { freq: 'week', every: 1 }, anchorDay: 1, startDate: today(), endDate: null,
      maxCount: null, enteredCount: 0, nextDate: today(), remind: false,
    } as any);
    const autoEnterDue = jest.spyOn(services, 'autoEnterDue');
    registerLiveTarget({ repo, services, budgetId: 'b1', getRate: getRate as any, db: null });
    mockQueue = [entry('b1', acc.id, food)];
    await runWidgetSave();
    expect(mockCompleted).toEqual([expect.objectContaining({ ok: true })]);
    expect(autoEnterDue).not.toHaveBeenCalled();
    expect((await repo.list<Transaction>('transactions')).filter((t) => t.name === 'Gym')).toHaveLength(0);
    expect(mockSnapshots).toHaveLength(1);
  });

  test('widgets cleared while the bootstrapped run auto-enters: no snapshot is published', async () => {
    const { bumpSnapshotGeneration } = require('../../../src/features/widgets/liveTarget');
    const autoEnter = require('../../../src/features/schedules/autoEnter');
    const driver = testDeviceDb({ 'budget.id': 'b1' }, async (db) => void (await seed(createSqliteRepository(db, 'b1'))));
    const db = await driver.open();
    mockDriver.current = { open: jest.fn(async () => db), destroy: jest.fn() };
    const spy = jest.spyOn(autoEnter, 'autoEnterSafely').mockImplementation(async () => bumpSnapshotGeneration()); // a sign-out lands mid-run
    try {
      await runWidgetSave();
      expect(spy).toHaveBeenCalledTimes(1);
    } finally {
      spy.mockRestore();
    }
    expect(mockSnapshots).toHaveLength(0);
  });

  test('bootstrapTarget closes the db it opened when reading the budget or the rates throws', async () => {
    const closeAsync = jest.fn(async () => {});
    const notADb = { $client: { closeAsync } }; // getSetting throws on it
    await expect(bootstrapTarget({ open: jest.fn(async () => notADb), destroy: jest.fn() } as any)).rejects.toThrow();
    expect(closeAsync).toHaveBeenCalledTimes(1);

    const driver = testDeviceDb({ 'budget.id': 'b1' });
    const db = await driver.open();
    const close2 = jest.fn(async () => {});
    (db as any).$client = { closeAsync: close2 };
    const spy = jest.spyOn(require('../../../src/data/sqliteRepository'), 'createSqliteRepository').mockImplementation((() => ({
      list: async () => { throw new Error('no such table: rates'); },
    })) as any);
    try {
      await expect(bootstrapTarget({ open: jest.fn(async () => db), destroy: jest.fn() } as any)).rejects.toThrow('no such table');
    } finally {
      spy.mockRestore();
    }
    expect(close2).toHaveBeenCalledTimes(1);
  });

  test('runWidgetSave resolves with the failed entries, their amount with the currency code, and the error', async () => {
    const repo = createMemoryRepository('b1');
    const { services, acc, food } = await seed(repo);
    registerLiveTarget({ repo, services, budgetId: 'b1', getRate: getRate as any, db: null });
    const bad = { ...entry('b1', acc.id, 'gone', 'x1'), amount: 25_000 };
    mockQueue = [bad, entry('b1', acc.id, food, 'x2')];
    expect(await runWidgetSave()).toEqual([{ entry: bad, amountText: 'IQD 25,000', error: 'Category not found' }]);
  });

  test("no budget id → every pending entry completes ok:false 'Open Budget to get started'", async () => {
    const closeAsync = jest.fn(async () => {});
    const driver = testDeviceDb({});
    const db = await driver.open();
    (db as any).$client = { closeAsync };
    mockDriver.current = { open: jest.fn(async () => db), destroy: jest.fn() };
    mockQueue = [entry('b1', 'a', 'c', 'x1'), entry('b1', 'a', 'c', 'x2')];
    await runWidgetSave();
    expect(mockCompleted).toEqual([
      { clientId: 'x1', ok: false, error: 'Open Budget to get started' },
      { clientId: 'x2', ok: false, error: 'Open Budget to get started' },
    ]);
    expect(mockSnapshots).toHaveLength(0);
    expect(closeAsync).toHaveBeenCalledTimes(1);
  });
});

describe('widgetSaveTask (the headless task)', () => {
  test('logs entry and success to the widget save log', async () => {
    const repo = createMemoryRepository('b1');
    const { services, acc, food } = await seed(repo);
    registerLiveTarget({ repo, services, budgetId: 'b1', getRate: getRate as any, db: null });
    mockQueue = [entry('b1', acc.id, food, 'x1')];
    await widgetSaveTask({});
    expect(mockLog).toEqual(['JS task entered', 'JS done']);
    expect(mockCompleted).toEqual([expect.objectContaining({ clientId: 'x1', ok: true })]);
    expect(mockStalled).toEqual([]);
  });

  test('logs entries it could not save with the first error', async () => {
    const repo = createMemoryRepository('b1');
    const { services, acc } = await seed(repo);
    registerLiveTarget({ repo, services, budgetId: 'b1', getRate: getRate as any, db: null });
    mockQueue = [entry('b1', acc.id, 'gone', 'x1')];
    await widgetSaveTask({});
    expect(mockLog).toEqual(['JS task entered', 'JS done: 1 not saved (Category not found)']);
  });

  test('an error resolves the task, logs it, marks the widgets stalled and leaves the entries queued', async () => {
    const warn = jest.spyOn(console, 'warn').mockImplementation(() => {});
    mockDriver.current = {
      open: jest.fn(async () => {
        throw new Error('disk I/O error');
      }),
      destroy: jest.fn(),
    };
    mockQueue = [entry('b1', 'a', 'c', 'x1')];
    await expect(widgetSaveTask({})).resolves.toBeUndefined();
    expect(mockLog).toEqual(['JS task entered', 'JS error: Error: disk I/O error']);
    expect(mockStalled).toEqual([true]);
    expect(mockCompleted).toEqual([]); // nothing recorded, so nothing leaves the queue
    warn.mockRestore();
  });
});

describe('clearWidgets', () => {
  test('a publish in flight when the clear happens does not call setSnapshot afterwards', async () => {
    const { clearWidgets } = require('../../../src/features/widgets/clear');
    const { publishSnapshot } = require('../../../src/features/widgets/publish');
    const { clearAll } = require('../../../src/platform/widgets');
    const repo = createMemoryRepository('b1');
    await seed(repo);
    const reading = publishSnapshot(repo, 'b1', null); // starts reading; clear lands before it writes
    await clearWidgets();
    await reading;
    expect(clearAll).toHaveBeenCalled();
    expect(mockSnapshots).toHaveLength(0);
    await publishSnapshot(repo, 'b1', null); // later publishes (a new sign-in) work again
    expect(mockSnapshots).toHaveLength(1);
  });

  test('also unregisters the live target', async () => {
    const { clearWidgets } = require('../../../src/features/widgets/clear');
    const { getLiveTarget } = require('../../../src/features/widgets/liveTarget');
    const repo = createMemoryRepository('b1');
    registerLiveTarget({ repo, services: createServices(repo, getRate as any), budgetId: 'b1', getRate: getRate as any, db: null });
    await clearWidgets();
    expect(getLiveTarget()).toBeNull();
  });
});
