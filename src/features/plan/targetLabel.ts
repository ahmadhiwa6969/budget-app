import { formatMoney } from '../../domain/money';
import type { Target } from '../../domain/types';

const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];

/** One-line description of a category's target, e.g. "200,000 monthly". */
export function targetLabel(t: Target): string {
  const amount = formatMoney(t.amount, 'IQD');
  switch (t.type) {
    case 'monthly':
      return `${amount} monthly`;
    case 'weekly':
      return `${amount} weekly`;
    case 'by_date':
      return `${amount} by ${MONTHS[Number(t.date.slice(5, 7)) - 1]} ${t.date.slice(0, 4)}`;
    case 'refill':
      return `Refill to ${amount}`;
    case 'spending_limit':
      return `Limit ${amount}`;
  }
}
