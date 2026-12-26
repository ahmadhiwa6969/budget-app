import type { Undone } from '../../data/deletion';
import type { Kept, Total } from '../../domain/many';
import { formatMoney } from '../../domain/money';
import type { UndoWords } from '../undo/undoOffer';

export type ManyAction = 'delete' | 'category';

const number = (n: number) => String(n).replace(/\B(?=(\d{3})+$)/g, ',');
export const count = (n: number, one: string, many = `${one}s`) => `${number(n)} ${n === 1 ? one : many}`;
const payments = (n: number) => count(n, 'payment');

export const doneText = (action: ManyAction, n: number) => `${payments(n)} ${action === 'delete' ? 'deleted' : 'changed'}`;

export function manyWords(action: ManyAction, n: number): UndoWords {
  const back = action === 'delete' ? 'brought back' : 'changed back';
  return { done: doneText(action, n), back: `${payments(n)} ${back}.`, failed: `The payment${n === 1 ? '' : 's'} couldn't be ${back}.` };
}

/** Nothing when all of them are back. */
export function undoneText(action: ManyAction, { back, cant }: Undone): string | undefined {
  if (!cant.length) return undefined;
  const isDelete = action === 'delete';
  const first = back === 0 ? 'None are' : `${payments(back)} ${back === 1 ? 'is' : 'are'}`;
  const rest = cant.map((c) => `${number(c.count)} ${isDelete ? "can't be" : c.count === 1 ? 'stays as it is' : 'stay as they are'}: ${c.why}`);
  return [`${first} ${isDelete ? 'back' : back === 1 ? 'as it was' : 'as they were'}.`, ...rest].join(' ');
}

/** On the web, when a request failed. An answer can also have been lost on its way, so this never says that the rest is not done. */
export function partlyDone(action: ManyAction, done: number, left: number): string {
  const isDelete = action === 'delete';
  if (!done) return `The server didn't confirm the ${isDelete ? 'deletion' : 'change'}. Nothing is lost: you can try again.`;
  const rest = left === 1 ? 'one: it is' : `${number(left)}: they are`;
  return `${payments(done)} ${done === 1 ? 'was' : 'were'} ${isDelete ? 'deleted' : 'changed'}. The server didn't confirm the other ${rest} still selected.`;
}

const ORDER: Kept[] = ['reconciled', 'transfer', 'split', 'loan', 'spending', 'automatic', 'empty'];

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
