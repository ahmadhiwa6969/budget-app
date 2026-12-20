import type { PlannedReminder } from '../../src/domain/reminders';

type Mod = typeof import('../../src/platform/notifications');

/** Loads the native module in a fresh registry against a mocked expo-notifications. */
function load(
  status: 'granted' | 'denied' | 'undetermined' = 'granted',
  canAskAgain = true,
  kv: Map<string, string> | 'broken' = new Map(),
) {
  const listeners: ((r: unknown) => void)[] = [];
  const calls: string[] = [];
  const N = {
    AndroidImportance: { DEFAULT: 3, HIGH: 4 },
    SchedulableTriggerInputTypes: { DATE: 'date' },
    setNotificationHandler: jest.fn(),
    setNotificationChannelAsync: jest.fn(async () => null),
    getPermissionsAsync: jest.fn(async () => ({ status, canAskAgain })),
    requestPermissionsAsync: jest.fn(async () => ({ status: 'denied' })),
    cancelAllScheduledNotificationsAsync: jest.fn(async () => {
      calls.push('cancel');
    }),
    dismissAllNotificationsAsync: jest.fn(async () => {
      calls.push('dismiss');
    }),
    scheduleNotificationAsync: jest.fn(async (req: { content: { title: string } }) => {
      calls.push(req.content.title);
      return 'id';
    }),
    getLastNotificationResponse: jest.fn((): unknown => null),
    clearLastNotificationResponse: jest.fn(),
    addNotificationResponseReceivedListener: jest.fn((l: (r: unknown) => void) => {
      listeners.push(l);
      return { remove: jest.fn() };
    }),
  };
  let mod!: Mod;
  jest.isolateModules(() => {
    jest.doMock('expo-notifications', () => N);
    const { Platform } = require('react-native');
    Object.defineProperty(Platform, 'OS', { value: 'android', configurable: true });
    const fail = () => {
      throw new Error('kv unavailable');
    };
    jest.doMock('expo-sqlite/kv-store', () => ({
      __esModule: true,
      default:
        kv === 'broken'
          ? { getItemSync: fail, setItemSync: fail }
          : { getItemSync: (k: string) => kv.get(k) ?? null, setItemSync: (k: string, v: string) => void kv.set(k, v) },
    }));
    mod = require('../../src/platform/notifications');
  });
  return { mod, N, calls, listeners };
}

const reminder = (title: string): PlannedReminder => ({
  scheduleId: 's1',
  date: '2026-12-16',
  kind: 'before',
  at: new Date(2026, 11, 15, 9, 0),
  title,
  body: 'From Cash',
});

const response = (id: string, scheduleId: unknown) => ({
  notification: { request: { identifier: id, content: { data: { scheduleId } } } },
});

test('on import: a soundless banner handler and the "bills" channel at HIGH importance (heads-up)', async () => {
  const { N } = load();
  expect(N.setNotificationChannelAsync).toHaveBeenCalledWith('bills', { name: 'Bill reminders', importance: 4 });
  const handler = (N.setNotificationHandler.mock.calls[0] as unknown as [{ handleNotification: () => Promise<object> }])[0];
  expect(await handler.handleNotification()).toMatchObject({ shouldShowBanner: true, shouldPlaySound: false });
});

test('rescheduleReminders cancels all, then schedules each on the bills channel', async () => {
  const { mod, N, calls } = load();
  await mod.rescheduleReminders([reminder('Rent — IQD 400,000 tomorrow')]);
  expect(calls).toEqual(['cancel', 'Rent — IQD 400,000 tomorrow']);
  expect(N.scheduleNotificationAsync).toHaveBeenCalledWith({
    content: { title: 'Rent — IQD 400,000 tomorrow', body: 'From Cash', data: { scheduleId: 's1' } },
    trigger: { type: 'date', date: new Date(2026, 11, 15, 9, 0), channelId: 'bills' },
  });
});

test('rescheduleReminders does nothing without permission', async () => {
  const { mod, N } = load('undetermined');
  await mod.rescheduleReminders([reminder('A')]);
  expect(N.cancelAllScheduledNotificationsAsync).not.toHaveBeenCalled();
  expect(N.scheduleNotificationAsync).not.toHaveBeenCalled();
});

test('a burst of reschedules never interleaves and ends on the latest plan', async () => {
  const { mod, calls } = load();
  const a = mod.rescheduleReminders([reminder('A')]);
  void mod.rescheduleReminders([reminder('B')]);
  const c = mod.rescheduleReminders([reminder('C')]);
  await Promise.all([a, c]);
  expect(calls).toEqual(['cancel', 'A', 'cancel', 'C']);
});

test('requestReminderPermission maps anything but granted to denied', async () => {
  const { mod } = load();
  expect(await mod.requestReminderPermission()).toBe('denied');
  expect(await mod.reminderPermission()).toBe('granted');
});

test('reminderPermission: denied that can still be asked (Android 13, never prompted) is undetermined', async () => {
  expect(await load('denied', true).mod.reminderPermission()).toBe('undetermined');
  expect(await load('denied', false).mod.reminderPermission()).toBe('denied');
});

test('Android 13+: one "Don\'t allow" (denied, can ask again) reads denied once the prompt was shown, also in a later session', async () => {
  const kv = new Map<string, string>();
  const first = load('denied', true, kv);
  expect(await first.mod.reminderPermission()).toBe('undetermined'); // never asked
  expect(await first.mod.requestReminderPermission()).toBe('denied');
  expect(await first.mod.reminderPermission()).toBe('denied');
  expect(kv.get(first.mod.ASKED_KEY)).toBe('1');
  // App restarted: the module is fresh, the device setting is not.
  expect(await load('denied', true, kv).mod.reminderPermission()).toBe('denied');
  // Granted later in Android settings: granted wins over the flag.
  expect(await load('granted', true, kv).mod.reminderPermission()).toBe('granted');
});

test('an unreadable kv store never throws: never-asked stays undetermined and asking still works', async () => {
  const { mod } = load('denied', true, 'broken');
  const warn = jest.spyOn(console, 'warn').mockImplementation(() => {});
  try {
    expect(await mod.reminderPermission()).toBe('undetermined');
    expect(await mod.requestReminderPermission()).toBe('denied');
    expect(warn).toHaveBeenCalledWith('Could not remember the notification prompt:', expect.any(Error));
  } finally {
    warn.mockRestore();
  }
});

test('cancelAllReminders waits for a run in progress, drops the queued plan, then cancels and clears the tray', async () => {
  const { mod, calls } = load();
  const a = mod.rescheduleReminders([reminder('A')]);
  void mod.rescheduleReminders([reminder('B')]); // queued behind A
  await mod.cancelAllReminders();
  await a;
  expect(calls).toEqual(['cancel', 'A', 'cancel', 'dismiss']);
});

test('onReminderTap: the launch response once, then later taps; each notification once', async () => {
  const { mod, N, listeners } = load();
  N.getLastNotificationResponse.mockReturnValueOnce(response('n1', 's1'));
  const cb = jest.fn();
  const off = mod.onReminderTap(cb);
  await Promise.resolve();
  await Promise.resolve();
  expect(cb).toHaveBeenCalledWith('s1');
  // Cleared once handled, so the same launch tap does not route again on the next launch or reload.
  expect(N.clearLastNotificationResponse).toHaveBeenCalledTimes(1);
  listeners[0](response('n1', 's1')); // the same notification again
  listeners[0](response('n2', 's2'));
  listeners[0](response('n3', 42)); // not one of ours
  expect(cb.mock.calls).toEqual([['s1'], ['s2']]);
  off();
  listeners[0](response('n4', 's4'));
  expect(cb).toHaveBeenCalledTimes(2);
});

test('the web twin is a no-op that reports no support', async () => {
  const web = require('../../src/platform/notifications.web') as Mod;
  expect(web.notificationsSupported).toBe(false);
  expect(await web.reminderPermission()).toBe('denied');
  expect(await web.requestReminderPermission()).toBe('denied');
  await expect(web.rescheduleReminders([reminder('A')])).resolves.toBeUndefined();
  await expect(web.cancelAllReminders()).resolves.toBeUndefined();
  expect(typeof web.onReminderTap(jest.fn())).toBe('function');
});
