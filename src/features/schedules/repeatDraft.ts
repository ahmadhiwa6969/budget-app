import type { Account, ScheduleRule, ScheduledTransaction, Transaction } from '../../domain/types';
import { dateLabel } from '../transactions/format';
import type { Mode } from '../transactions/parts';

export type Ends = { kind: 'never' } | { kind: 'date'; date: string } | { kind: 'count'; count: number };

/** Repeat / Ends / Remind me as the forms hold them. `remind: null` means "use the default". */
export type RepeatDraft = { rule: ScheduleRule | null; ends: Ends; remind: boolean | null };

export const NO_REPEAT: RepeatDraft = { rule: null, ends: { kind: 'never' }, remind: null };

/** Decision 14: on for expenses and for transfers into an "I owe" account; off otherwise. */
export function defaultRemind(mode: Mode, toAccount?: Account): boolean {
  if (mode === 'expense') return true;
  if (mode === 'transfer') return toAccount?.type === 'liability';
  return false;
}

/** "Never", "On 31 Jan 2027" or "After 12 times". */
export function endsLabel(ends: Ends): string {
  switch (ends.kind) {
    case 'never':
      return 'Never';
    case 'date':
      // A fixed "now" keeps the label a date (never "Today" / "Yesterday").
      return `On ${dateLabel(ends.date, '0000-01-01')}`;
    case 'count':
      return ends.count === 1 ? 'After 1 time' : `After ${ends.count} times`;
  }
}

/** The stored end fields for a draft's Ends. */
export function endsFields(ends: Ends): { endDate: string | null; maxCount: number | null } {
  return {
    endDate: ends.kind === 'date' ? ends.date : null,
    maxCount: ends.kind === 'count' ? ends.count : null,
  };
}

/** The caption shown (and Save blocked) when Ends is on a date before the first date. */
export function endsError(draft: RepeatDraft, startDate: string): string | null {
  return draft.rule && draft.ends.kind === 'date' && draft.ends.date < startDate ? 'Ends before it starts' : null;
}

/** A stored schedule as a draft. */
export function draftOf(s: ScheduledTransaction): RepeatDraft {
  const ends: Ends =
    s.endDate !== null ? { kind: 'date', date: s.endDate } : s.maxCount !== null ? { kind: 'count', count: s.maxCount } : { kind: 'never' };
  return { rule: s.rule, ends, remind: s.remind };
}

/** The live schedule an edited row was entered by (its form links there instead of offering Repeat). */
export function scheduleOf(edit: Transaction | undefined, schedules: ScheduledTransaction[]): ScheduledTransaction | undefined {
  return edit?.scheduleId ? schedules.find((s) => s.id === edit.scheduleId && !s.deleted) : undefined;
}
