import { useCallback, useEffect, useState } from 'react';

import {
  notificationsSupported,
  reminderPermission,
  requestReminderPermission,
} from '../../platform/notifications';

/**
 * Notification permission for Remind me. `denied` is true once the phone has said no (asked here,
 * or blocked in settings); `ensure()` asks when it still can and resolves to whether reminders can show.
 */
export function useReminderPermission(): { denied: boolean; ensure(): Promise<boolean> } {
  const [denied, setDenied] = useState(false);

  useEffect(() => {
    if (!notificationsSupported) return;
    let alive = true;
    reminderPermission().then(
      (p) => alive && setDenied(p === 'denied'),
      (e) => console.warn('Could not read the notification permission:', e),
    );
    return () => {
      alive = false;
    };
  }, []);

  const ensure = useCallback(async () => {
    if (!notificationsSupported) return false;
    try {
      if ((await reminderPermission()) === 'granted') {
        setDenied(false);
        return true;
      }
      const granted = (await requestReminderPermission()) === 'granted';
      setDenied(!granted);
      return granted;
    } catch (e) {
      console.warn('Could not ask for the notification permission:', e);
      return false;
    }
  }, []);

  return { denied, ensure };
}
