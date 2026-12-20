import { type Href, useRouter } from 'expo-router';
import { useEffect } from 'react';
import { AppState } from 'react-native';
import type { TableName } from '../../data/repository';
import { planReminders } from '../../domain/reminders';
import type { Account, Category, Payee, ScheduledTransaction } from '../../domain/types';
import { notificationsSupported, onReminderTap, rescheduleReminders } from '../../platform/notifications';
import { useRepo } from '../data';

/** Tables whose changes can change a reminder's date or text. */
const REMINDER_TABLES: TableName[] = ['scheduled_transactions', 'accounts', 'payees', 'categories'];

/**
 * Keeps the phone's bill reminders in step with the schedules: on mount, on changes (bursts
 * coalesced), and on every return to the foreground it cancels them all and schedules the next
 * 30 days. A tapped reminder opens its schedule. Renders nothing; does nothing on web.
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
      await rescheduleReminders(planReminders({ schedules, accounts, payees, categories, now: new Date() }));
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
