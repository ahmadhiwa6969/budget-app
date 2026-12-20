import { type Href, useRouter } from 'expo-router';
import { useEffect } from 'react';
import { AppState } from 'react-native';
import type { TableName } from '../../data/repository';
import { planReminders } from '../../domain/reminders';
import type { Account, Category, Payee, ScheduledTransaction } from '../../domain/types';
import {
  notificationsSupported,
  onReminderTap,
  reminderPermission,
  requestReminderPermission,
  rescheduleReminders,
} from '../../platform/notifications';
import { useRepo } from '../data';

/** Tables whose changes can change a reminder's date or text. */
const REMINDER_TABLES: TableName[] = ['scheduled_transactions', 'accounts', 'payees', 'categories'];

/** The prompt in flight, shared so overlapping loads never show it twice. */
let prompting: Promise<unknown> | null = null;

/**
 * Shows the Android 13+ notification prompt when there is something to remind and it was never
 * asked (schedules that came by sync or from the web never passed through a Repeat toggle). The
 * request stores the device's "asked" flag, so a refusal is never asked again.
 */
async function askOnceIfNeeded(): Promise<void> {
  if (!prompting) {
    prompting = (async () => {
      if ((await reminderPermission()) === 'undetermined') await requestReminderPermission();
    })().finally(() => {
      prompting = null;
    });
  }
  await prompting;
}

/**
 * Keeps the phone's bill reminders in step with the schedules: on mount, on changes (bursts
 * coalesced), and on every return to the foreground it cancels them all and schedules the next
 * 30 days, first asking for permission once if it was never asked. A tapped reminder opens its schedule. Renders nothing; does nothing on web.
 */
export function ReminderBridge() {
  if (!notificationsSupported) return null;
  return <Active />;
}

function Active() {
  const repo = useRepo();
  const router = useRouter();

  useEffect(() => {
    let alive = true;
    let queued = false;
    let seq = 0;
    const load = async () => {
      const mine = ++seq;
      const [schedules, accounts, payees, categories] = await Promise.all([
        repo.list<ScheduledTransaction>('scheduled_transactions'),
        repo.list<Account>('accounts'),
        repo.list<Payee>('payees'),
        repo.list<Category>('categories'),
      ]);
      if (!alive || mine !== seq) return; // a newer load has the fresher rows
      const plan = planReminders({ schedules, accounts, payees, categories, now: new Date() });
      if (plan.length > 0) await askOnceIfNeeded();
      if (!alive || mine !== seq) return; // superseded while the prompt was up
      await rescheduleReminders(plan);
    };
    const run = () => void load().catch((e) => console.warn('Could not update reminders:', e));
    const unsub = repo.onChange((t) => {
      if (!REMINDER_TABLES.includes(t) || queued) return;
      queued = true;
      queueMicrotask(() => {
        queued = false;
        if (alive) run();
      });
    });
    const appState = AppState.addEventListener('change', (s) => s === 'active' && run());
    run();
    return () => {
      alive = false;
      unsub();
      appState.remove();
    };
  }, [repo]);

  useEffect(() => onReminderTap((id) => router.push(`/schedule/${id}` as Href)), [router]);

  return null;
}
