import type { CaptureAction } from '../../domain/capture/types';

export const ACTION_LABELS: Record<CaptureAction, string> = {
  spent: 'Spent',
  money_in: 'Money in',
  refund: 'Refund',
  move_out: 'Moved to another account',
  move_in: 'Moved in from another account',
  ignore: 'Not a payment',
};
