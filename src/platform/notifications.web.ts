import type { PlannedReminder } from '../domain/reminders';

/** The web app has no notifications: Remind me is hidden and nothing is scheduled. */
export const notificationsSupported = false;

export async function reminderPermission(): Promise<'granted' | 'denied' | 'undetermined'> {
  return 'denied';
}

export async function requestReminderPermission(): Promise<'granted' | 'denied'> {
  return 'denied';
}

export async function rescheduleReminders(_plan: PlannedReminder[]): Promise<void> {}

export async function cancelAllReminders(): Promise<void> {}

export function onReminderTap(_cb: (scheduleId: string) => void): () => void {
  return () => {};
}
