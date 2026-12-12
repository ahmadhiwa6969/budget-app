import type { EntryResult, WidgetEntry } from '../../src/features/widgets/entries';
import { EMPTY_SNAPSHOT } from '../../src/features/widgets/types';

type Bridge = typeof import('../../src/platform/widgets');

/** Loads the bridge in a fresh module registry, with `native` as the BudgetWidgets module (null = absent). */
function loadBridge(native: object | null): { bridge: Bridge; lookups: string[] } {
  const lookups: string[] = [];
  let bridge!: Bridge;
  jest.isolateModules(() => {
    jest.doMock('expo', () => ({
      requireOptionalNativeModule: (name: string) => {
        lookups.push(name);
        return native;
      },
    }));
    bridge = require('../../src/platform/widgets');
  });
  return { bridge, lookups };
}

const entry: WidgetEntry = {
  clientId: '0193a1b2-0000-7000-8000-000000000001',
  budgetId: 'b1',
  kind: 'expense',
  amount: 5000,
  accountId: 'a1',
  categoryId: 'c1',
  date: '2026-12-11',
};

afterEach(() => jest.dontMock('expo'));

describe('platform/widgets bridge', () => {
  test('the headless task name is BudgetWidgetSave', () => {
    expect(loadBridge(null).bridge.HEADLESS_TASK).toBe('BudgetWidgetSave');
  });

  test('under Jest (no BudgetWidgets native module) the real bridge is unavailable and a no-op', async () => {
    let bridge!: Bridge;
    jest.isolateModules(() => {
      bridge = require('../../src/platform/widgets');
    });
    expect(bridge.widgetsAvailable).toBe(false);
    await expect(bridge.takePending()).resolves.toEqual([]);
  });

  test('without the native module every function resolves and widgetsAvailable is false', async () => {
    const { bridge, lookups } = loadBridge(null);
    expect(lookups).toEqual(['BudgetWidgets']);
    expect(bridge.widgetsAvailable).toBe(false);
    await expect(bridge.setSnapshot(EMPTY_SNAPSHOT('2026-12-11T10:00:00.000Z'))).resolves.toBeUndefined();
    await expect(bridge.takePending()).resolves.toEqual([]);
    await expect(bridge.completeEntries([{ clientId: entry.clientId, ok: true, label: 'x' }])).resolves.toBeUndefined();
    await expect(bridge.clearAll()).resolves.toBeUndefined();
  });

  test('with a mocked native module, setSnapshot sends JSON.stringify(snapshot) and takePending parses the array', async () => {
    const native = {
      setSnapshot: jest.fn(async (_json: string) => {}),
      takePending: jest.fn(async () => JSON.stringify([entry])),
      completeEntries: jest.fn(async (_json: string) => {}),
      clearAll: jest.fn(async () => {}),
    };
    const { bridge } = loadBridge(native);
    expect(bridge.widgetsAvailable).toBe(true);

    const snapshot = EMPTY_SNAPSHOT('2026-12-11T10:00:00.000Z');
    await bridge.setSnapshot(snapshot);
    expect(native.setSnapshot).toHaveBeenCalledWith(JSON.stringify(snapshot));

    await expect(bridge.takePending()).resolves.toEqual([entry]);

    const results: EntryResult[] = [
      { clientId: entry.clientId, ok: true, label: 'IQD 5,000 · Food' },
      { clientId: 'other', ok: false, error: 'Account not found' },
    ];
    await bridge.completeEntries(results);
    expect(native.completeEntries).toHaveBeenCalledWith(JSON.stringify(results));

    await bridge.clearAll();
    expect(native.clearAll).toHaveBeenCalledTimes(1);
  });

  test('takePending treats an empty or malformed queue as no entries', async () => {
    const native = { takePending: jest.fn(async () => '') };
    const { bridge } = loadBridge(native);
    await expect(bridge.takePending()).resolves.toEqual([]);
    native.takePending.mockResolvedValueOnce('not json');
    await expect(bridge.takePending()).resolves.toEqual([]);
    native.takePending.mockResolvedValueOnce('{"a":1}');
    await expect(bridge.takePending()).resolves.toEqual([]);
  });

  test('getSaveLog parses the native save log and drops malformed events', async () => {
    const log = [
      { at: 1, stage: 'enqueued 00000001 (widget 7)' },
      { at: 2, stage: 'service start failed: IllegalStateException: Not allowed to start service' },
    ];
    const native = { getDiagnostics: jest.fn(async () => JSON.stringify([...log, { at: 'x' }, null])) };
    const { bridge } = loadBridge(native);
    await expect(bridge.getSaveLog()).resolves.toEqual(log);
    native.getDiagnostics.mockResolvedValueOnce('not json');
    await expect(bridge.getSaveLog()).resolves.toEqual([]);
    native.getDiagnostics.mockResolvedValueOnce('');
    await expect(bridge.getSaveLog()).resolves.toEqual([]);
  });

  test('logSaveEvent and markStalled call the module and never throw', async () => {
    const native = {
      logSaveEvent: jest.fn(async (_s: string) => {}),
      markStalled: jest.fn(async () => {
        throw new Error('React context lost');
      }),
    };
    const { bridge } = loadBridge(native);
    await bridge.logSaveEvent('JS task entered');
    expect(native.logSaveEvent).toHaveBeenCalledWith('JS task entered');
    await expect(bridge.markStalled()).resolves.toBeUndefined();
    expect(native.markStalled).toHaveBeenCalledTimes(1);
    // An older native build without these functions: no-ops.
    const old = loadBridge({}).bridge;
    await expect(old.getSaveLog()).resolves.toEqual([]);
    await expect(old.logSaveEvent('x')).resolves.toBeUndefined();
    await expect(old.markStalled()).resolves.toBeUndefined();
  });
});
