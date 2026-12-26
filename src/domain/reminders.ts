import { formatMoney } from './money';
import { occurrencesBetween, scheduleLabel, shiftDays } from './schedule';
import type { Account, Category, Payee, ScheduledTransaction } from './types';

/** One local notification to schedule: the day before (`before`) or the day of (`day`) an occurrence. */
export type PlannedReminder = {
  scheduleId: string;
  date: string;
  kind: 'before' | 'day';
  at: Date;
  title: string;
  body: string;
};

/** Reminders fire at this local hour. */
const REMIND_HOUR = 12;

const pad2 = (n: number) => String(n).padStart(2, '0');
const localDate = (d: Date) => `${d.getFullYear()}-${pad2(d.getMonth() + 1)}-${pad2(d.getDate())}`;

/** 09:00 device-local on `date` (YYYY-MM-DD) shifted by `offsetDays`. */
function nineAm(date: string, offsetDays: number): Date {
  const [y, m, d] = date.split('-').map(Number);
  return new Date(y, m - 1, d + offsetDays, REMIND_HOUR, 0);
}

/**
 * Reminders for every live, unfinished schedule with Remind me on: 09:00 local the day before and on
 * the day of each occurrence not yet entered, for occurrences dated today through today + `days`.
 * Trigger times not after `now` are dropped; the soonest `cap` are kept, sorted by time.
 */
export function planReminders(input: {
  schedules: ScheduledTransaction[];
  accounts: Account[];
  payees: Payee[];
  categories: Category[];
  now: Date;
  days?: number;
  cap?: number;
}): PlannedReminder[] {
  const { schedules, accounts, payees, categories, now, days = 30, cap = 50 } = input;
  const from = localDate(now);
  const to = shiftDays(from, days);
  const out: PlannedReminder[] = [];
  for (const s of schedules) {
    if (s.deleted || !s.remind || s.nextDate === null) continue;
    const account = accounts.find((a) => a.id === s.accountId && !a.deleted && !a.closed);
    if (!account) continue; // Decision 17: a schedule on a gone or closed account cannot be entered either.
    const head = `${scheduleLabel(s, payees, categories)} — ${formatMoney(Math.abs(s.amount), account.currency, { withCode: true })}`;
    const body = `From ${account.name}`;
    // occurrencesBetween starts at enteredCount, so an occurrence entered today gets no reminder.
    for (const o of occurrencesBetween(s, from, to)) {
      out.push({ scheduleId: s.id, date: o.date, kind: 'before', at: nineAm(o.date, -1), title: `${head} tomorrow`, body });
      out.push({ scheduleId: s.id, date: o.date, kind: 'day', at: nineAm(o.date, 0), title: `${head} today`, body });
    }
  }
  return out
    .filter((r) => r.at.getTime() > now.getTime())
    .sort((a, b) => a.at.getTime() - b.at.getTime() || (a.scheduleId < b.scheduleId ? -1 : a.scheduleId > b.scheduleId ? 1 : 0))
    .slice(0, cap);
}
