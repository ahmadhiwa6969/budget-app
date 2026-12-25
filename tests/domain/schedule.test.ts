import {
  REPEAT_PRESETS,
  ScheduleShape,
  assertRule,
  entersFirst,
  monthlyEquivalent,
  occurrenceAt,
  occurrenceId,
  occurrencesBetween,
  planCatchUp,
  ruleLabel,
  shiftDays,
  upcoming,
} from '../../src/domain/schedule';
import type { ScheduleRule, ScheduledTransaction } from '../../src/domain/types';

const s = (rule: ScheduleRule, start: string, extra?: Partial<ScheduleShape>): ScheduleShape => ({
  rule,
  startDate: start,
  anchorDay: Number(start.slice(8)),
  endDate: null,
  maxCount: null,
  ...extra,
});

const sched = (id: string, name: string, start: string, extra?: Partial<ScheduledTransaction>): ScheduledTransaction => ({
  id,
  budgetId: 'b1',
  updatedAt: '',
  deleted: false,
  accountId: 'a1',
  transferAccountId: null,
  categoryId: null,
  payeeId: null,
  name,
  amount: -1_000,
  rule: { freq: 'week', every: 1 },
  anchorDay: Number(start.slice(8)),
  startDate: start,
  endDate: null,
  maxCount: null,
  enteredCount: 0,
  nextDate: start,
  remind: true,
  ...extra,
});

test('shiftDays crosses months, years and leap days', () => {
  expect(shiftDays('2026-12-14', 18)).toBe('2027-01-01');
  expect(shiftDays('2028-03-01', -1)).toBe('2028-02-29');
  expect(shiftDays('2026-12-14', -60)).toBe('2026-10-15');
});

test('occurrenceId is UUIDv5 of scheduleId|date', () => {
  expect(occurrenceId('s1', '2026-12-14')).toBe('8c4c9427-4f91-59a7-beb6-627813a388b9');
  expect(occurrenceId('s1', '2026-12-14', 'to')).toBe('336408c2-f335-571c-8f53-d0495d5356db');
  expect(occurrenceId('s1', '2026-12-14', 'from')).toBe('8c4c9427-4f91-59a7-beb6-627813a388b9');
});

test('index 0 is the start date', () => {
  expect(occurrenceAt(s({ freq: 'month', every: 1 }, '2027-01-31'), 0)).toBe('2027-01-31');
});

test('monthly on the 31st clamps and returns to the anchor', () => {
  const m = s({ freq: 'month', every: 1 }, '2027-01-31');
  expect([1, 2, 13].map((i) => occurrenceAt(m, i))).toEqual(['2027-02-28', '2027-03-31', '2028-02-29']);
});

test('every 3 months from the 30th', () => {
  const m = s({ freq: 'month', every: 3 }, '2026-11-30');
  expect([1, 2].map((i) => occurrenceAt(m, i))).toEqual(['2027-02-28', '2027-05-30']);
});

test('yearly on Feb 29', () => {
  const y = s({ freq: 'year', every: 1 }, '2028-02-29');
  expect([1, 4].map((i) => occurrenceAt(y, i))).toEqual(['2029-02-28', '2032-02-29']);
});

test('weeks and days', () => {
  expect(occurrenceAt(s({ freq: 'week', every: 2 }, '2026-12-14'), 2)).toBe('2027-01-11');
  expect(occurrenceAt(s({ freq: 'day', every: 1 }, '2026-12-14'), 18)).toBe('2027-01-01');
});

test('ends: max count and end date (inclusive)', () => {
  expect(occurrenceAt(s({ freq: 'month', every: 1 }, '2026-12-14', { maxCount: 3 }), 3)).toBeNull();
  expect(occurrenceAt(s({ freq: 'month', every: 1 }, '2026-12-14', { maxCount: 3 }), 2)).toBe('2027-02-14');
  const w = s({ freq: 'week', every: 1 }, '2026-12-14', { endDate: '2027-01-10' });
  expect(occurrenceAt(w, 3)).toBe('2027-01-04');
  expect(occurrenceAt(w, 4)).toBeNull();
  expect(occurrenceAt(s({ freq: 'week', every: 1 }, '2026-12-14', { endDate: '2027-01-04' }), 3)).toBe('2027-01-04');
});

test('occurrencesBetween skips entered indices and honours the window and ends', () => {
  const w = { ...s({ freq: 'week', every: 1 }, '2026-12-01', { maxCount: 5 }), enteredCount: 2 };
  expect(occurrencesBetween(w, '2026-12-01', '2027-03-01')).toEqual([
    { index: 2, date: '2026-12-15' },
    { index: 3, date: '2026-12-22' },
    { index: 4, date: '2026-12-29' },
  ]);
  expect(occurrencesBetween(w, '2026-12-16', '2026-12-22')).toEqual([{ index: 3, date: '2026-12-22' }]);
  expect(occurrencesBetween(w, '2027-01-01', '2027-02-01')).toEqual([]);
});

test('planCatchUp keeps the last 60 days', () => {
  const r = planCatchUp({ ...s({ freq: 'week', every: 1 }, '2026-09-01'), enteredCount: 0 }, '2026-12-14');
  expect(r.enter.map((o) => o.date)).toEqual(['2026-10-20', '2026-10-27', '2026-11-03', '2026-11-10', '2026-11-17', '2026-11-24', '2026-12-01', '2026-12-08']);
  expect(r.nextIndex).toBe(15);
});

test.each([
  ['2026-12-14', true],
  ['2026-12-15', false], // still to come
  ['2026-10-15', true], // 60 days ago
  ['2026-10-14', false], // left out: later ones are entered
])('entersFirst: a new schedule from %s: %p', (start, expected) => {
  const { rule, startDate, endDate, maxCount } = s({ freq: 'week', every: 1 }, start);
  expect(entersFirst({ rule, startDate, endDate, maxCount }, '2026-12-14')).toBe(expected);
});

test('entersFirst: the only one is entered however old it is', () => {
  expect(entersFirst({ rule: { freq: 'week', every: 1 }, startDate: '2026-01-01', endDate: null, maxCount: 1 }, '2026-12-14')).toBe(true);
});

test('planCatchUp with nothing in the window enters only the latest', () => {
  const r = planCatchUp({ ...s({ freq: 'year', every: 1 }, '2025-06-01'), enteredCount: 0 }, '2026-12-14');
  expect(r.enter).toEqual([{ index: 1, date: '2026-06-01' }]);
  expect(r.nextIndex).toBe(2);
});

test('planCatchUp on a years-old daily schedule enters at most 61 rows', () => {
  const r = planCatchUp({ ...s({ freq: 'day', every: 1 }, '2020-01-01'), enteredCount: 0 }, '2026-12-14');
  expect(r.enter).toHaveLength(61);
  expect(r.enter[0].date).toBe('2026-10-15');
  expect(r.enter[60].date).toBe('2026-12-14');
  expect(occurrenceAt(s({ freq: 'day', every: 1 }, '2020-01-01'), r.nextIndex)).toBe('2026-12-15');
});

test('planCatchUp respects enteredCount and max count', () => {
  const r = planCatchUp({ ...s({ freq: 'month', every: 1 }, '2026-10-20', { maxCount: 2 }), enteredCount: 1 }, '2026-12-14');
  expect(r).toEqual({ enter: [{ index: 1, date: '2026-11-20' }], nextIndex: 2 });
});

test('planCatchUp latest-only fallback respects an end date', () => {
  const r = planCatchUp(
    { ...s({ freq: 'month', every: 1 }, '2025-01-10', { endDate: '2025-05-01' }), enteredCount: 0 },
    '2026-12-14',
  );
  expect(r).toEqual({ enter: [{ index: 3, date: '2025-04-10' }], nextIndex: 4 });
});

test('planCatchUp with nothing due enters nothing', () => {
  const r = planCatchUp({ ...s({ freq: 'month', every: 1 }, '2026-11-20'), enteredCount: 1 }, '2026-12-14');
  expect(r).toEqual({ enter: [], nextIndex: 1 });
});

test("upcoming lists every occurrence in the window, soonest first, isNext on each schedule's first", () => {
  const rent = sched('r', 'Rent', '2026-12-16');
  const gym = sched('g', 'Gym', '2026-12-02', { enteredCount: 2, nextDate: '2026-12-16' });
  const gone = sched('x', 'Deleted', '2026-12-15', { deleted: true });
  const done = sched('d', 'Done', '2026-12-15', { nextDate: null });
  const items = upcoming([rent, done, gym, gone], '2026-12-14', '2027-01-13');
  expect(items.map((i) => [i.schedule.id, i.index, i.date, i.isNext])).toEqual([
    ['g', 2, '2026-12-16', true],
    ['r', 0, '2026-12-16', true],
    ['g', 3, '2026-12-23', false],
    ['r', 1, '2026-12-23', false],
    ['g', 4, '2026-12-30', false],
    ['r', 2, '2026-12-30', false],
    ['g', 5, '2027-01-06', false],
    ['r', 3, '2027-01-06', false],
    ['g', 6, '2027-01-13', false],
    ['r', 4, '2027-01-13', false],
  ]);
});

test('upcoming breaks name ties by id', () => {
  const a = sched('b', 'Same', '2026-12-16');
  const b = sched('a', 'Same', '2026-12-16');
  expect(upcoming([a, b], '2026-12-14', '2026-12-16').map((i) => i.schedule.id)).toEqual(['a', 'b']);
});

test('monthlyEquivalent', () => {
  expect(monthlyEquivalent(-90_000, { freq: 'month', every: 3 })).toBe(-30_000);
  expect(monthlyEquivalent(-70_000, { freq: 'week', every: 1 })).toBe(-304_375);
  expect(monthlyEquivalent(1_000, { freq: 'day', every: 1 })).toBe(30_438);
  expect(monthlyEquivalent(-1_000, { freq: 'day', every: 1 })).toBe(-30_438);
  expect(monthlyEquivalent(120_000, { freq: 'year', every: 1 })).toBe(10_000);
});

test('labels', () => {
  expect(REPEAT_PRESETS.map((p) => p.label)).toEqual(['Every week', 'Every 2 weeks', 'Every month', 'Every 3 months', 'Every year']);
  expect(REPEAT_PRESETS.map((p) => ruleLabel(p.rule))).toEqual(REPEAT_PRESETS.map((p) => p.label));
  expect(ruleLabel({ freq: 'day', every: 5 })).toBe('Every 5 days');
  expect(ruleLabel({ freq: 'month', every: 1 })).toBe('Every month');
});

test('assertRule refuses every 0 and 100', () => {
  expect(() => assertRule({ freq: 'week', every: 0 })).toThrow('Invalid repeat');
  expect(() => assertRule({ freq: 'week', every: 100 })).toThrow('Invalid repeat');
  expect(() => assertRule({ freq: 'week', every: 1.5 })).toThrow('Invalid repeat');
  expect(() => assertRule({ freq: 'hour', every: 1 } as unknown as ScheduleRule)).toThrow('Invalid repeat');
  expect(() => assertRule({ freq: 'day', every: 99 })).not.toThrow();
  expect(() => assertRule({ freq: 'year', every: 1 })).not.toThrow();
});
