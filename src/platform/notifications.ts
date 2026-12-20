import * as Notifications from 'expo-notifications';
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

if (Platform.OS === 'android') {
  Notifications.setNotificationChannelAsync(CHANNEL_ID, {
    name: 'Bill reminders',
    importance: Notifications.AndroidImportance.DEFAULT,
  }).catch((e) => console.warn('Could not create the reminders channel:', e));
}

/**
 * Android 13+ reports "denied" (with canAskAgain) before the prompt was ever shown, since
 * notifications are off until granted: that reads as "undetermined" here.
 */
export async function reminderPermission(): Promise<'granted' | 'denied' | 'undetermined'> {
  const { status, canAskAgain } = await Notifications.getPermissionsAsync();
  if (status === 'granted') return 'granted';
  return status === 'denied' && !canAskAgain ? 'denied' : 'undetermined';
}

/** Shows the Android 13+ prompt when it can still be shown; resolves to the outcome. */
export async function requestReminderPermission(): Promise<'granted' | 'denied'> {
  const { status } = await Notifications.requestPermissionsAsync();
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

/** Notification ids already handed to a tap callback (the OS keeps returning the launch response). */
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
    cb(scheduleId);
  };
  Notifications.getLastNotificationResponseAsync().then(handle, (e) =>
    console.warn('Could not read the last notification:', e),
  );
  const sub = Notifications.addNotificationResponseReceivedListener(handle);
  return () => {
    alive = false;
    sub.remove();
  };
}
