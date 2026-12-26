import type { Undone } from '../../data/deletion';
import type { Kept, Total } from '../../domain/many';
import { formatMoney } from '../../domain/money';
import type { UndoWords } from '../undo/undoOffer';

export type ManyAction = 'delete' | 'category';

const number = (n: number) => String(n).replace(/\B(?=(\d{3})+$)/g, ',');
export const count = (n: number, one: string, many = `${one}s`) => `${number(n)} ${n === 1 ? one : many}`;
const payments = (n: number) => count(n, 'payment');

const pastOf = (action: ManyAction) => (action === 'delete' ? 'deleted' : 'changed');
export const doneText = (action: ManyAction, n: number) => `${payments(n)} ${pastOf(action)}`;

/** `isUnsure`, on the web: the server didn't say whether it is done. */
export function manyWords(action: ManyAction, n: number, isUnsure = false): UndoWords {
  const back = action === 'delete' ? 'brought back' : 'changed back';
  return {
    done: isUnsure ? `${payments(n)} may be ${pastOf(action)}` : doneText(action, n),
    back: !isUnsure ? `${payments(n)} ${back}.` : n === 1 ? 'The payment is as it was.' : 'The payments are as they were.',
    failed: `The payment${n === 1 ? '' : 's'} couldn't be ${back}.`,
  };
}

/** Nothing when all of them are back. */
export function undoneText(action: ManyAction, { back, cant }: Undone): string | undefined {
  if (!cant.length) return undefined;
  const isDelete = action === 'delete';
  const first = back === 0 ? 'None are' : `${payments(back)} ${back === 1 ? 'is' : 'are'}`;
  const rest = cant.map((c) => `${number(c.count)} ${isDelete ? "can't be" : c.count === 1 ? 'stays as it is' : 'stay as they are'}: ${c.why}`);
  return [`${first} ${isDelete ? 'back' : back === 1 ? 'as it was' : 'as they were'}.`, ...rest].join(' ');
}

const ORDER: Kept[] = ['reconciled', 'transfer', 'debt', 'split', 'loan', 'spending', 'automatic', 'empty'];

/** What an action leaves alone, one line for each reason. */
export function keptLines(action: ManyAction, kept: Partial<Record<Kept, number>>): string[] {
  const line = (why: Kept, n: number): string => {
    const one = n === 1;
    const stay = one ? 'stays' : 'stay';
    switch (why) {
      case 'reconciled':
        return `${count(n, 'reconciled payment')} ${stay}: open ${one ? 'it' : 'one'} to delete it.`;
      case 'transfer':
        return `${count(n, 'transfer')} ${stay}: ${one ? 'it has' : 'they have'} no category.`;
      case 'debt':
        return `${count(n, 'transfer')} with an “I owe” account ${stay}: open ${one ? 'it' : 'one'} to choose its category.`;
      case 'split':
        return `${count(n, 'split payment')} ${stay}: each part has its own category.`;
      case 'loan':
        return `${count(n, 'loan')} ${stay}: ${one ? 'its' : 'their'} category is a person.`;
      case 'spending':
        return `${count(n, 'expense')} ${stay}: Ready to Assign is for income.`;
      case 'automatic':
        return `${count(n, 'automatic adjustment')} ${stay}.`;
      case 'empty':
        return `${count(n, 'payment')} without an amount ${stay}.`;
    }
  };
  return ORDER.flatMap((why) => (kept[why] ? [line(why, kept[why])] : []));
}

export function totalsText(totals: Total[]): string {
  const all = totals.map((t) => formatMoney(t.amount, t.currency, { withCode: true }));
  return all.length < 2 ? (all[0] ?? '') : `${all.slice(0, -1).join(', ')} and ${all[all.length - 1]}`;
}
