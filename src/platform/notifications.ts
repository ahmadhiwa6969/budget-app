import * as Notifications from 'expo-notifications';
import Storage from 'expo-sqlite/kv-store';
import { Platform } from 'react-native';

import type { PlannedReminder } from '../domain/reminders';

/** Android channel for bill reminders (Decision 19). */
const CHANNEL_ID = 'bills';

/** Device builds have local notifications; the web twin (notifications.web.ts) says false. */
export const notificationsSupported = true;

// A reminder that arrives while the app is open shows as a banner, without sound.
Notifications.setNotificationHandler({
  handleNotification: async () => ({
    shouldShowBanner: true,
    shouldShowList: true,
    shouldPlaySound: false,
    shouldSetBadge: false,
  }),
});

// HIGH so a bill shows as a heads-up notification. Android fixes a channel's importance once it is
// created on a phone (only the user can change it after), so this must not be lowered later.
if (Platform.OS === 'android') {
  Notifications.setNotificationChannelAsync(CHANNEL_ID, {
    name: 'Bill reminders',
    importance: Notifications.AndroidImportance.HIGH,
  }).catch((e) => console.warn('Could not create the reminders channel:', e));
}

/** Device setting (kept across sign-outs: the permission belongs to the phone, not the account). */
export const ASKED_KEY = 'reminders.permissionAsked';

function wasAsked(): boolean {
  try {
    return Storage.getItemSync(ASKED_KEY) === '1';
  } catch {
    return false;
  }
}

function markAsked(): void {
  try {
    Storage.setItemSync(ASKED_KEY, '1');
  } catch (e) {
    console.warn('Could not remember the notification prompt:', e);
  }
}

/**
 * Android 13+ reports "denied" with canAskAgain both before the prompt was ever shown and after a
 * single "Don't allow". The stored "asked" flag tells them apart: never asked reads "undetermined",
 * refused reads "denied". A second refusal (canAskAgain false) or notifications off in settings
 * on older Android read "denied" either way.
 */
export async function reminderPermission(): Promise<'granted' | 'denied' | 'undetermined'> {
  const { status, canAskAgain } = await Notifications.getPermissionsAsync();
  if (status === 'granted') return 'granted';
  return status === 'denied' && (!canAskAgain || wasAsked()) ? 'denied' : 'undetermined';
}

/** Shows the Android 13+ prompt when it can still be shown; resolves to the outcome. */
export async function requestReminderPermission(): Promise<'granted' | 'denied'> {
  const { status } = await Notifications.requestPermissionsAsync();
  markAsked();
  return status === 'granted' ? 'granted' : 'denied';
}

async function apply(plan: PlannedReminder[]): Promise<void> {
  if ((await reminderPermission()) !== 'granted') return;
  await Notifications.cancelAllScheduledNotificationsAsync();
  for (const r of plan) {
    await Notifications.scheduleNotificationAsync({
      content: { title: r.title, body: r.body, data: { scheduleId: r.scheduleId } },
      trigger: { type: Notifications.SchedulableTriggerInputTypes.DATE, date: r.at, channelId: CHANNEL_ID },
    });
  }
}

let latest: PlannedReminder[] | null = null;
let running: Promise<void> | null = null;

async function drain(): Promise<void> {
  try {
    while (latest) {
      const plan = latest;
      latest = null;
      try {
        await apply(plan);
      } catch (e) {
        console.warn('Could not schedule reminders:', e);
      }
    }
  } finally {
    running = null;
  }
}

/**
 * Cancels every scheduled reminder, then schedules `plan`. Does nothing without permission. Calls
 * are serialised and a burst collapses to its latest plan, so two runs never interleave.
 */
export function rescheduleReminders(plan: PlannedReminder[]): Promise<void> {
  latest = plan;
  running ??= drain();
  return running;
}

/**
 * Sign-out / account switch: drops any queued plan, waits out a run in progress, then cancels every
 * scheduled reminder and clears the ones in the tray, so the old account's bills never show. Never throws.
 */
export async function cancelAllReminders(): Promise<void> {
  latest = null;
  try {
    await running;
    await Notifications.cancelAllScheduledNotificationsAsync();
    await Notifications.dismissAllNotificationsAsync();
  } catch (e) {
    console.warn('Could not cancel reminders:', e);
  }
}

/** Notification ids already handed to a tap callback (guards a remount within the same JS run). */
const handled = new Set<string>();

/** Calls `cb` with the schedule id of a tapped reminder: the one that opened the app, then any later tap. */
export function onReminderTap(cb: (scheduleId: string) => void): () => void {
  let alive = true;
  const handle = (response: Notifications.NotificationResponse | null) => {
    if (!alive || !response) return;
    const { identifier, content } = response.notification.request;
    const scheduleId = content.data?.scheduleId;
    if (typeof scheduleId !== 'string' || handled.has(identifier)) return;
    handled.add(identifier);
    // Forget the launch response, so the next launch or a JS reload does not open it again.
    try {
      Notifications.clearLastNotificationResponse();
    } catch (e) {
      console.warn('Could not clear the last notification:', e);
    }
    cb(scheduleId);
  };
  // Handled a tick later, as the async read used to be, so a cold-start route waits for mount.
  Promise.resolve()
    .then(() => handle(Notifications.getLastNotificationResponse()))
    .catch((e) => console.warn('Could not read the last notification:', e));
  const sub = Notifications.addNotificationResponseReceivedListener(handle);
  return () => {
    alive = false;
    sub.remove();
  };
}
