import { planReminders } from '../../src/domain/reminders';
import type { Account, Category, Payee, ScheduledTransaction } from '../../src/domain/types';

const base = { budgetId: 'b1', updatedAt: '', deleted: false };
const cash: Account = { ...base, id: 'a1', name: 'Cash', type: 'cash', currency: 'IQD', closed: false, sort: 0, icon: null };
const card: Account = { ...base, id: 'a2', name: 'Visa', type: 'card', currency: 'USD', closed: false, sort: 1, icon: null };
const payees: Payee[] = [{ ...base, id: 'p1', name: 'Landlord', defaultCategoryId: null }];
const categories: Category[] = [
  { ...base, id: 'c1', groupId: 'g1', name: 'Internet', sort: 0, hidden: false, icon: null, color: null, systemKey: null, target: null },
];

const sched = (id: string, extra: Partial<ScheduledTransaction> = {}): ScheduledTransaction => {
  const startDate = extra.startDate ?? extra.nextDate ?? '2026-12-16';
  return {
    ...base,
    id,
    accountId: 'a1',
    transferAccountId: null,
    categoryId: null,
    payeeId: null,
    name: 'Rent',
    amount: -400_000,
    rule: { freq: 'month', every: 1 },
    anchorDay: Number(startDate.slice(8)),
    startDate,
    endDate: null,
    maxCount: null,
    enteredCount: 0,
    nextDate: startDate,
    remind: true,
    ...extra,
  };
};

const now = new Date(2026, 11, 14, 8, 0);
const plan = (schedules: ScheduledTransaction[], at: Date = now, extra: { days?: number; cap?: number } = {}) =>
  planReminders({ schedules, accounts: [cash, card], payees, categories, now: at, ...extra });

test('day before and day of at 09:00 local, with the spec text', () => {
  const out = plan([sched('s1')]);
  expect(out.slice(0, 2).map((r) => [r.kind, r.date, r.at.getHours(), r.at.getMinutes(), r.title])).toEqual([
    ['before', '2026-12-16', 9, 0, 'Rent — IQD 400,000 tomorrow'],
    ['day', '2026-12-16', 9, 0, 'Rent — IQD 400,000 today'],
  ]);
  expect(out[0].at.getDate()).toBe(15);
  expect(out[1].at.getDate()).toBe(16);
  expect(out[0].body).toBe('From Cash');
  expect(out[0].scheduleId).toBe('s1');
  // The next month's pair (16 Jan) is 33 days out, past the 30-day window.
  expect(out).toHaveLength(2);
});

test('past trigger times are dropped (opened at 10:00 on the due day)', () => {
  const out = plan([sched('s1')], new Date(2026, 11, 16, 10, 0));
  expect(out.filter((r) => r.date === '2026-12-16')).toEqual([]);
  expect(out.every((r) => r.at.getTime() > new Date(2026, 11, 16, 10, 0).getTime())).toBe(true);

  // At 08:00 on the due day only the day-of reminder is still ahead.
  const early = plan([sched('s1')], new Date(2026, 11, 16, 8, 0));
  expect(early.filter((r) => r.date === '2026-12-16').map((r) => r.kind)).toEqual(['day']);
});

test('a schedule already entered today (nextDate moved on) gets no day-of reminder', () => {
  // Weekly from 16 Dec; today's (16 Dec) occurrence is entered, so the next is the 23rd.
  const entered = sched('s1', { startDate: '2026-12-16', rule: { freq: 'week', every: 1 }, enteredCount: 1, nextDate: '2026-12-23' });
  const out = plan([entered], new Date(2026, 11, 16, 8, 0));
  expect(out.some((r) => r.date === '2026-12-16')).toBe(false);
  expect(out[0]).toMatchObject({ kind: 'before', date: '2026-12-23' });
});

test('remind off, deleted and finished schedules get nothing', () => {
  expect(plan([sched('s1', { remind: false })])).toEqual([]);
  expect(plan([sched('s2', { deleted: true })])).toEqual([]);
  expect(plan([sched('s3', { nextDate: null, maxCount: 1, enteredCount: 1 })])).toEqual([]);
});

test('only the next 30 days; at most 50, soonest kept', () => {
  // Monthly on the 16th: 16 Dec is in, 16 Jan (33 days) is out.
  expect(new Set(plan([sched('s1')]).map((r) => r.date))).toEqual(new Set(['2026-12-16']));
  // A schedule 31 days out gets nothing; 30 days out still does.
  expect(plan([sched('s2', { startDate: '2027-01-14' })])).toEqual([]);
  expect(plan([sched('s3', { startDate: '2027-01-13' })]).map((r) => r.kind)).toEqual(['before', 'day']);

  const daily = sched('d', { name: 'Bread', amount: -1_000, startDate: '2026-12-15', rule: { freq: 'day', every: 1 } });
  const out = plan([daily]);
  expect(out).toHaveLength(50);
  const times = out.map((r) => r.at.getTime());
  expect(times).toEqual([...times].sort((a, b) => a - b));
  expect(out[0]).toMatchObject({ kind: 'before', date: '2026-12-15' }); // 14 Dec 09:00, an hour from now
  expect(out[49].at.getTime()).toBeLessThan(new Date(2027, 0, 9).getTime());
  expect(plan([daily], now, { cap: 3 })).toHaveLength(3);
});

test('label falls back to payee, then category, then "Scheduled"', () => {
  const title = (extra: Partial<ScheduledTransaction>) => plan([sched('s', { name: null, ...extra })])[0].title;
  expect(title({ payeeId: 'p1', categoryId: 'c1' })).toBe('Landlord — IQD 400,000 tomorrow');
  expect(title({ categoryId: 'c1' })).toBe('Internet — IQD 400,000 tomorrow');
  expect(title({})).toBe('Scheduled — IQD 400,000 tomorrow');
});

test('a foreign-currency account shows its amount with the code; income reads unsigned', () => {
  const out = plan([sched('s', { accountId: 'a2', name: 'Netflix', amount: -1_599 })]);
  expect(out[0]).toMatchObject({ title: 'Netflix — USD 15.99 tomorrow', body: 'From Visa' });
  expect(plan([sched('s', { amount: 250_000, name: 'Salary' })])[0].title).toBe('Salary — IQD 250,000 tomorrow');
});

test('a schedule whose account is gone or closed is skipped', () => {
  expect(plan([sched('s', { accountId: 'gone' })])).toEqual([]);
  const closed = planReminders({ schedules: [sched('s')], accounts: [{ ...cash, closed: true }], payees, categories, now });
  expect(closed).toEqual([]);
});
