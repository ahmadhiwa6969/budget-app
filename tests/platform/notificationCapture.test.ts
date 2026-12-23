import type { QueuedNotification } from '../../src/platform/notificationCapture';

// Every sample text here is invented; it says nothing about how any payment app writes.
type Bridge = typeof import('../../src/platform/notificationCapture');

/** Loads the bridge in a fresh module registry, with `native` as the NotificationCapture module (null = absent). */
function loadBridge(native: object | null, os: 'android' | 'web' = 'android'): { bridge: Bridge; lookups: string[] } {
  const lookups: string[] = [];
  let bridge!: Bridge;
  jest.isolateModules(() => {
    jest.doMock('expo', () => ({
      requireOptionalNativeModule: (name: string) => {
        lookups.push(name);
        return native;
      },
    }));
    jest.doMock('react-native', () => ({ Platform: { OS: os } }));
    bridge = require('../../src/platform/notificationCapture');
  });
  return { bridge, lookups };
}

const OFF = { enabled: false, granted: false, connected: false, sdk: 0, smsApp: null, smsAppUnknown: false, clearPending: false, accessPage: 'list', apps: [] };
const queued: QueuedNotification = {
  seq: 7,
  pkg: 'com.example.pay',
  key: 'ab12',
  when: 1_766_400_000_000,
  postedAt: 1_766_400_000_500,
  text: 'Paid 5,000 IQD\nCard ••••',
};

let logs: jest.SpyInstance[];
beforeEach(() => {
  logs = (['log', 'info', 'warn', 'error'] as const).map((m) => jest.spyOn(console, m).mockImplementation(() => {}));
});
afterEach(() => {
  const calls = logs.flatMap((l) => l.mock.calls);
  logs.forEach((l) => l.mockRestore());
  jest.dontMock('expo');
  jest.dontMock('react-native');
  expect(calls).toEqual([]); // notification text must never reach a log
});

describe('platform/notificationCapture bridge', () => {
  test('without the native module, capture is unsupported and every call resolves to its empty value', async () => {
    const { bridge, lookups } = loadBridge(null);
    expect(lookups).toEqual(['NotificationCapture']);
    expect(bridge.captureAvailable).toBe(false);
    await expect(bridge.captureStatus()).resolves.toEqual({ unsupported: 'build', ...OFF });
    await expect(bridge.enableCapture(['com.example.pay'])).resolves.toBeUndefined();
    await expect(bridge.readCaptureQueue()).resolves.toEqual([]);
    await expect(bridge.ackCaptureQueue([1])).resolves.toBeUndefined();
    await expect(bridge.listLauncherApps()).resolves.toEqual([]);
    await expect(bridge.openNotificationAccess()).resolves.toBeNull();
    await expect(bridge.clearNativeCapture()).resolves.toBeUndefined();
  });

  test('on web the status says web', async () => {
    await expect(loadBridge(null, 'web').bridge.captureStatus()).resolves.toEqual({ unsupported: 'web', ...OFF });
  });

  test('with the module, status, queue and app list are parsed', async () => {
    const status = {
      unsupported: null,
      enabled: true,
      granted: true,
      connected: false,
      sdk: 35,
      smsApp: 'com.example.sms',
      smsAppUnknown: false,
      clearPending: false,
      accessPage: 'own',
      apps: [
        { pkg: 'com.example.pay', installed: true, lastAt: 1_766_400_000_500, code: 1, noAmount: 2, other: 3 },
        { pkg: 'com.example.bank', installed: false, lastAt: null, code: 0, noAmount: 0, other: 0 },
      ],
    };
    const apps = [{ pkg: 'com.example.pay', label: 'Pay' }];
    const { bridge } = loadBridge({
      getStatus: async () => JSON.stringify(status),
      readQueue: async () => JSON.stringify([queued]),
      listLauncherApps: async () => JSON.stringify(apps),
      openNotificationAccess: async () => 'own',
    });
    expect(bridge.captureAvailable).toBe(true);
    await expect(bridge.captureStatus()).resolves.toEqual(status);
    await expect(bridge.readCaptureQueue()).resolves.toEqual([queued]);
    await expect(bridge.listLauncherApps()).resolves.toEqual(apps);
    await expect(bridge.openNotificationAccess()).resolves.toBe('own');
  });

  test('C12: a build without the listener still reports that capture was left on', async () => {
    const native = { unsupported: 'build', enabled: true, granted: false, connected: false, sdk: 35, smsApp: null, smsAppUnknown: false, clearPending: false, accessPage: 'list', apps: [] };
    const { bridge } = loadBridge({ getStatus: async () => JSON.stringify(native) });
    await expect(bridge.captureStatus()).resolves.toEqual(native);
  });

  test('malformed JSON gives empty values', async () => {
    for (const bad of ['', 'Paid 5,000 IQD', '{"a":1}', 'null', '3']) {
      const get = async () => bad;
      const { bridge } = loadBridge({ readQueue: get, listLauncherApps: get });
      await expect(bridge.readCaptureQueue()).resolves.toEqual([]);
      await expect(bridge.listLauncherApps()).resolves.toEqual([]);
    }
  });

  test('an unreadable status is an error without its text, not a state', async () => {
    const wrongType = JSON.stringify({ ...OFF, enabled: 'yes' });
    const noMarker = JSON.stringify({ ...OFF, clearPending: undefined });
    for (const bad of ['', 'Paid 5,000 IQD', '{"a":1}', 'null', wrongType, noMarker]) {
      const { bridge } = loadBridge({ getStatus: async () => bad });
      await expect(bridge.captureStatus()).rejects.toThrow(/^The state of payment capture could not be read\.$/);
    }
  });

  test('a clear that did not finish is passed on', async () => {
    const native = { unsupported: null, ...OFF, clearPending: true };
    const { bridge } = loadBridge({ getStatus: async () => JSON.stringify(native) });
    expect(await bridge.captureStatus()).toEqual(native);
  });

  test('says when Android names no messages app, because nothing is read then', async () => {
    const native = { unsupported: null, ...OFF, enabled: true, smsAppUnknown: true };
    const { bridge } = loadBridge({ getStatus: async () => JSON.stringify(native) });
    expect(await bridge.captureStatus()).toMatchObject({ enabled: true, smsApp: null, smsAppUnknown: true });
    // A status that leaves it out must not look as if messages were read.
    const { smsAppUnknown: _, ...without } = native;
    const older = loadBridge({ getStatus: async () => JSON.stringify(without) }).bridge;
    await expect(older.captureStatus()).rejects.toThrow();
  });

  test('entries with a missing or wrong-typed field are skipped', async () => {
    const without = (field: keyof QueuedNotification) => ({ ...queued, [field]: undefined });
    const fields = Object.keys(queued) as (keyof QueuedNotification)[];
    const bad = [
      null,
      'Paid 5,000 IQD',
      ...fields.map(without),
      ...fields.map((f) => ({ ...queued, [f]: typeof queued[f] === 'number' ? '7' : 7 })),
    ];
    const app = { pkg: 'com.example.pay', installed: true, lastAt: null, code: 0, noAmount: 0, other: 0 };
    const { bridge } = loadBridge({
      readQueue: async () => JSON.stringify([...bad, queued]),
      listLauncherApps: async () => JSON.stringify([null, { pkg: 'a.b' }, { pkg: 1, label: 'x' }, { pkg: 'a.b', label: 'AB' }]),
      getStatus: async () =>
        JSON.stringify({ unsupported: null, enabled: true, granted: true, connected: true, sdk: 35, smsApp: null, smsAppUnknown: false, clearPending: false, accessPage: 'own', apps: [{ ...app, code: 'x' }, { ...app, installed: 1 }, null, app] }),
    });
    await expect(bridge.readCaptureQueue()).resolves.toEqual([queued]);
    await expect(bridge.listLauncherApps()).resolves.toEqual([{ pkg: 'a.b', label: 'AB' }]);
    expect((await bridge.captureStatus()).apps).toEqual([app]);
  });

  test('enable, ack and clear reach the module; an empty ack does not', async () => {
    const native = {
      enableCapture: jest.fn(async (_p: string[]) => {}),
      ackQueue: jest.fn(async (_s: number[]) => {}),
      clearAll: jest.fn(async () => {}),
    };
    const { bridge } = loadBridge(native);
    await bridge.enableCapture(['com.example.pay']);
    expect(native.enableCapture).toHaveBeenCalledWith(['com.example.pay']);
    await bridge.ackCaptureQueue([]);
    expect(native.ackQueue).not.toHaveBeenCalled();
    await bridge.ackCaptureQueue([7, 8]);
    expect(native.ackQueue).toHaveBeenCalledWith([7, 8]);
    await bridge.clearNativeCapture();
    expect(native.clearAll).toHaveBeenCalledTimes(1);
  });

  test('C16: a failed clear is not reported as success', async () => {
    const { bridge } = loadBridge({ clearAll: jest.fn(async () => Promise.reject(new Error('storage'))) });
    await expect(bridge.clearNativeCapture()).rejects.toThrow();
  });
});
