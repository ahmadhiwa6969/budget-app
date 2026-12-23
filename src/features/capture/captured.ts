import type { PossibleDuplicate } from '../../domain/capture/decide';
import type { CaptureItem } from '../../domain/capture/types';
import type { Transaction } from '../../domain/types';

// What waits for the owner. The Plan card counts it and the Captured screen lists it.

/** The captured payments that nobody approved yet, oldest first. A transfer is one payment: the row that the money leaves. */
export const readyToApprove = (transactions: Transaction[]): Transaction[] =>
  transactions
    .filter((t) => !t.deleted && !t.approved && t.categorySource === 'captured' && (t.kind !== 'transfer' || t.amount < 0))
    .sort((a, b) => `${a.date} ${a.time ?? ''}`.localeCompare(`${b.date} ${b.time ?? ''}`) || a.id.localeCompare(b.id));

/** The messages that need an answer, and those that Budget has not decided about: both are open to the owner. */
export const isOpen = (i: CaptureItem): boolean => i.status === 'check' || i.status === 'waiting';

export type CapturedCounts = { approve: number; check: number; duplicates: number };

/** `2 to approve · 1 to check`; null when there is nothing. */
export function countsLabel({ approve, check, duplicates }: CapturedCounts): string | null {
  const parts = [
    approve > 0 && `${approve} to approve`,
    check > 0 && `${check} to check`,
    duplicates > 0 && `${duplicates} possible ${duplicates === 1 ? 'duplicate' : 'duplicates'}`,
  ].filter((p) => p !== false);
  return parts.length > 0 ? parts.join(' · ') : null;
}

/** Whether a row is one of the two of a pair. A transfer is there with either of its rows. */
export const isInPair = ({ captured }: PossibleDuplicate, t: Transaction): boolean =>
  captured.id === t.id || (t.transferPeerId !== null && captured.id === t.transferPeerId);
