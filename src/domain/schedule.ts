import { categoryName } from './budget';
import { divRoundHalfAway } from './money';
import type { Category, Payee, ScheduleRule, ScheduledTransaction, Transaction } from './types';
import { uuidv5 } from './uuid5';

export const SCHEDULE_NAMESPACE = '3f6c1d2a-8b4e-4f7a-9c15-2d8e6b0a4c71';

export type ScheduleShape = Pick<ScheduledTransaction, 'rule' | 'startDate' | 'anchorDay' | 'endDate' | 'maxCount'>;
export type Occurrence = { index: number; date: string };
export type UpcomingItem = { schedule: ScheduledTransaction; index: number; date: string; isNext: boolean };

const DAY_MS = 86_400_000;

// Dates are YYYY-MM-DD strings handled as UTC day numbers; no local-time Date math.
function toDayNumber(date: string): number {
  return Date.UTC(Number(date.slice(0, 4)), Number(date.slice(5, 7)) - 1, Number(date.slice(8, 10))) / DAY_MS;
}

function fromDayNumber(day: number): string {
  return new Date(day * DAY_MS).toISOString().slice(0, 10);
}

function daysInMonth(year: number, month0: number): number {
  return new Date(Date.UTC(year, month0 + 1, 0)).getUTCDate();
}

const pad2 = (n: number) => String(n).padStart(2, '0');

export function shiftDays(date: string, n: number): string {
  return fromDayNumber(toDayNumber(date) + n);
}

const FREQS: ScheduleRule['freq'][] = ['day', 'week', 'month', 'year'];

export function assertRule(rule: ScheduleRule): void {
  if (!FREQS.includes(rule.freq) || !Number.isInteger(rule.every) || rule.every < 1 || rule.every > 99) {
    throw new Error('Invalid repeat');
  }
}

/** Step of the rule in days (day/week) or months (month/year). */
function step(rule: ScheduleRule): { unit: 'days' | 'months'; size: number } {
  switch (rule.freq) {
    case 'day':
      return { unit: 'days', size: rule.every };
    case 'week':
      return { unit: 'days', size: 7 * rule.every };
    case 'month':
      return { unit: 'months', size: rule.every };
    case 'year':
      return { unit: 'months', size: 12 * rule.every };
  }
}

/** Date of occurrence `index`, ignoring the end date and max count. Computed from the start, so clamping never drifts. */
function rawAt(s: ScheduleShape, index: number): string {
  const st = step(s.rule);
  if (st.unit === 'days') return shiftDays(s.startDate, index * st.size);
  const months = Number(s.startDate.slice(0, 4)) * 12 + Number(s.startDate.slice(5, 7)) - 1 + index * st.size;
  const year = Math.floor(months / 12);
  const month0 = months % 12;
  const day = Math.min(s.anchorDay, daysInMonth(year, month0));
  return `${year}-${pad2(month0 + 1)}-${pad2(day)}`;
}

/** Smallest index whose raw date is ≥ `date` (0 if the start is already on or after it). */
function firstIndexOnOrAfter(s: ScheduleShape, date: string): number {
  const st = step(s.rule);
  if (st.unit === 'days') {
    const diff = toDayNumber(date) - toDayNumber(s.startDate);
    return diff <= 0 ? 0 : Math.ceil(diff / st.size);
  }
  const monthsApart =
    (Number(date.slice(0, 4)) - Number(s.startDate.slice(0, 4))) * 12 +
    (Number(date.slice(5, 7)) - Number(s.startDate.slice(5, 7)));
  let i = Math.max(0, Math.floor(monthsApart / st.size));
  while (rawAt(s, i) < date) i++;
  return i;
}

/** Exclusive upper bound on valid indices from max count and end date (Infinity if open-ended). */
function indexBound(s: ScheduleShape): number {
  let bound = s.maxCount ?? Infinity;
  if (s.endDate !== null) bound = Math.min(bound, firstIndexOnOrAfter(s, shiftDays(s.endDate, 1)));
  return bound;
}

/** Date of occurrence `index`; null past `maxCount` or `endDate` (inclusive). */
export function occurrenceAt(s: ScheduleShape, index: number): string | null {
  if (index < 0 || index >= indexBound(s)) return null;
  return rawAt(s, index);
}

function range(s: ScheduleShape, from: number, to: number): Occurrence[] {
  const out: Occurrence[] = [];
  for (let i = from; i < to; i++) out.push({ index: i, date: rawAt(s, i) });
  return out;
}

/** Occurrences with index ≥ enteredCount dated within [from, to], ascending. */
export function occurrencesBetween(
  s: ScheduleShape & { enteredCount: number },
  from: string,
  to: string,
): Occurrence[] {
  const start = Math.max(s.enteredCount, firstIndexOnOrAfter(s, from));
  const end = Math.min(indexBound(s), firstIndexOnOrAfter(s, shiftDays(to, 1)));
  return range(s, start, end);
}

/**
 * Which due occurrences (date ≤ today, index ≥ enteredCount) to enter: those dated ≥ today − backfillDays,
 * or only the latest due one if none are that recent. `nextIndex` is the index after the last due one.
 */
export function planCatchUp(
  s: ScheduleShape & { enteredCount: number },
  today: string,
  backfillDays = 60,
): { enter: Occurrence[]; nextIndex: number } {
  const dueEnd = Math.min(indexBound(s), firstIndexOnOrAfter(s, shiftDays(today, 1)));
  if (dueEnd <= s.enteredCount) return { enter: [], nextIndex: s.enteredCount };
  const windowStart = Math.max(s.enteredCount, firstIndexOnOrAfter(s, shiftDays(today, -backfillDays)));
  const enter = windowStart < dueEnd ? range(s, windowStart, dueEnd) : range(s, dueEnd - 1, dueEnd);
  return { enter, nextIndex: dueEnd };
}

/** Whether a new schedule enters its first payment as soon as it is saved: not when that is still to come, or long ago. */
export function entersFirst(s: Omit<ScheduleShape, 'anchorDay'>, today: string): boolean {
  const { enter } = planCatchUp({ ...s, anchorDay: Number(s.startDate.slice(8, 10)), enteredCount: 0 }, today);
  return enter[0]?.index === 0;
}

/** Deterministic transaction id for a schedule's occurrence; the transfer to-leg uses side 'to'. */
export function occurrenceId(scheduleId: string, date: string, side: 'from' | 'to' = 'from'): string {
  return uuidv5(side === 'to' ? `${scheduleId}|${date}|to` : `${scheduleId}|${date}`, SCHEDULE_NAMESPACE);
}

/**
 * Deterministic id of the schedule whose occurrence 0 is an existing transaction, so a repeated save
 * or a second device writes the same row. `n` counts earlier schedules of that transaction that were
 * deleted. A transfer has one id whichever leg is given.
 */
export function scheduleIdFrom(first: Pick<Transaction, 'id' | 'transferPeerId'>, n: number): string {
  const key = first.transferPeerId !== null && first.transferPeerId < first.id ? first.transferPeerId : first.id;
  return uuidv5(`first|${key}|${n}`, SCHEDULE_NAMESPACE);
}

/** Every occurrence of live, unfinished schedules dated in [from, to]; sorted by date, then name, then id. */
export function upcoming(schedules: ScheduledTransaction[], from: string, to: string): UpcomingItem[] {
  const items: UpcomingItem[] = [];
  for (const schedule of schedules) {
    if (schedule.deleted || schedule.nextDate === null) continue;
    for (const o of occurrencesBetween(schedule, from, to)) {
      items.push({ schedule, index: o.index, date: o.date, isNext: o.index === schedule.enteredCount });
    }
  }
  const cmp = (a: string, b: string) => (a < b ? -1 : a > b ? 1 : 0);
  return items.sort(
    (a, b) =>
      cmp(a.date, b.date) ||
      cmp(a.schedule.name ?? '', b.schedule.name ?? '') ||
      cmp(a.schedule.id, b.schedule.id) ||
      a.index - b.index,
  );
}

/** Amount per month (365.25/12 days per month), rounded half away from zero. */
export function monthlyEquivalent(amount: number, rule: ScheduleRule): number {
  switch (rule.freq) {
    case 'day':
      return divRoundHalfAway(amount * 1461, 48 * rule.every); // 365.25/12 = 1461/48
    case 'week':
      return divRoundHalfAway(amount * 1461, 48 * 7 * rule.every);
    case 'month':
      return divRoundHalfAway(amount, rule.every);
    case 'year':
      return divRoundHalfAway(amount, 12 * rule.every);
  }
}

/** Decision 19: a schedule's display name is its name, else its payee's, else its category's, else "Scheduled". */
export function scheduleLabel(s: ScheduledTransaction, payees: Payee[], categories: Category[]): string {
  if (s.name) return s.name;
  const payee = s.payeeId ? payees.find((p) => p.id === s.payeeId) : undefined;
  if (payee) return payee.name;
  const category = s.categoryId ? categories.find((c) => c.id === s.categoryId) : undefined;
  if (category) return categoryName(category);
  return 'Scheduled';
}

const UNIT: Record<ScheduleRule['freq'], string> = { day: 'day', week: 'week', month: 'month', year: 'year' };

export function ruleLabel(rule: ScheduleRule): string {
  return rule.every === 1 ? `Every ${UNIT[rule.freq]}` : `Every ${rule.every} ${UNIT[rule.freq]}s`;
}

export const REPEAT_PRESETS: { label: string; rule: ScheduleRule }[] = (
  [
    { freq: 'week', every: 1 },
    { freq: 'week', every: 2 },
    { freq: 'month', every: 1 },
    { freq: 'month', every: 3 },
    { freq: 'year', every: 1 },
  ] as ScheduleRule[]
).map((rule) => ({ label: ruleLabel(rule), rule }));
