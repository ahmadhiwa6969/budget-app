import { findAllSimilar, type MessageReading, postedDate, queryFor } from '../../domain/capture/decide';
import { captureTokens, nameText } from '../../domain/capture/text';
import type { CaptureAction, CaptureContext, CaptureItem, CheckReason, Similar } from '../../domain/capture/types';
import { hasStopWord } from '../../domain/capture/words';
import { scheduleLabel } from '../../domain/schedule';
import type { RegisterItem } from '../accounts/balances';
import { dateLabel } from '../transactions/format';
import { isolated } from './bidi';

export const ACTION_LABELS: Record<CaptureAction, string> = {
  spent: 'Spent',
  money_in: 'Money in',
  refund: 'Refund',
  move_out: 'Moved to another account',
  move_in: 'Moved in from another account',
  ignore: 'Not a payment',
};

/** A date for the middle of a line. */
export function dateInLine(date: string): string {
  const label = dateLabel(date);
  return label === 'Today' || label === 'Yesterday' ? label.toLowerCase() : label;
}

/** A payment that came another way, beside a captured one. */
export const alsoEntered = ({ title, tx }: Pick<RegisterItem, 'title' | 'tx'>): string => `Also entered: ${isolated(title)}, ${dateInLine(tx.date)}`;

/** Another message of the same app, which has no payment to name it by. */
export function otherMessage({ postedAt }: Pick<CaptureItem, 'postedAt'>): string {
  const { date, time } = postedDate(postedAt);
  return `Other message: ${dateInLine(date)} ${time}`;
}

/** What may already stand for a payment, in words. */
export function noticeText(similar: Similar, { schedules, payees, categories }: Pick<CaptureContext, 'schedules' | 'payees' | 'categories'>): string {
  switch (similar.kind) {
    case 'transaction':
      return 'You may have entered this already';
    case 'item':
      return 'Same amount a few minutes earlier';
    case 'other_side':
      return 'This may be the other side of a move';
    case 'schedule': {
      const schedule = schedules.find((s) => s.id === similar.scheduleId);
      if (!schedule?.nextDate) return 'You may have entered this already';
      return `This looks like ${isolated(scheduleLabel(schedule, payees, categories))}, due ${dateInLine(schedule.nextDate)}`;
    }
  }
}

function reasonOf(item: CaptureItem, { prefill, currency, signedAmount }: MessageReading, ctx: CaptureContext): string | null {
  if (item.status === 'waiting') return 'Budget has not looked at this yet';
  switch (item.reason) {
    case null:
      return null;
    case 'new_message':
      return 'New kind of message';
    case 'stop_word':
      return 'May not have gone through';
    case 'amount':
      return 'Check the amount';
    case 'money_in':
      return 'Money coming in';
    case 'failed':
      return item.detail === null ? "Couldn't be saved" : `Couldn't be saved: ${item.detail}`;
    case 'new_name': {
      const text = item.text ?? '';
      const name = prefill.name && nameText(text, captureTokens(text), prefill.name);
      return name ? `First time from ${isolated(name)}` : 'First time from this shop or person';
    }
    case 'no_account':
      return prefill.accountId === null && currency !== null ? `No account for ${currency}` : 'Choose the other account';
    default: {
      // It was held for something that may have changed since.
      const { accountId, otherAccountId } = prefill;
      if (accountId === null || currency === null || signedAmount === null) return null;
      const similar = findAllSimilar(queryFor(item, { accountId, otherAccountId, currency, signedAmount }), ctx).at(0);
      return similar ? noticeText(similar, ctx) : null;
    }
  }
}

/** Held for a payment that may be there already. The form says that itself, by its current values. */
const ABOUT_SIMILAR: (CheckReason | null)[] = ['same_again', 'other_side', 'already_entered', 'scheduled'];
export const withoutSimilar = (item: CaptureItem): CaptureItem => (ABOUT_SIMILAR.includes(item.reason) ? { ...item, reason: null } : item);

/** Why the owner is asked. That a payment may have failed is always said, whatever else is asked. */
export function checkReasons(item: CaptureItem, reading: MessageReading, ctx: CaptureContext): string[] {
  const mayHaveFailed = item.reason !== 'stop_word' && hasStopWord(item.text ?? '');
  const reason = reasonOf(item, reading, ctx);
  return [...(reason === null ? [] : [reason]), ...(mayHaveFailed ? ['May not have gone through'] : [])];
}
