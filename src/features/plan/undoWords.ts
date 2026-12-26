import { today } from '../../data/serviceUtils';
import { monthLabel } from '../../domain/forecast';
import { formatMoney } from '../../domain/money';
import { isolated } from '../capture/bidi';
import { count } from '../many/words';
import type { UndoWords } from '../undo/undoOffer';

// What the undo bar says after an action on the Plan. `failed`, on the web: only a part of it is done, or the server didn't say whether it is.

const iqd = (amount: number) => formatMoney(amount, 'IQD', { withCode: true });
/** Names the month unless it is this one. */
const inMonth = (month: string) => (month === today().slice(0, 7) ? '' : ` in ${monthLabel(month)}`);
export type Failed = null | 'partly' | 'unsure';
const isDone = (verb: string, failed: Failed) => (failed === 'unsure' ? `may be ${verb}` : failed ? `only partly ${verb}` : verb);

export const assignedWords = (amount: number, name: string, month: string, failed: Failed = null): UndoWords => ({
  done: `${iqd(amount)} ${isDone('assigned', failed)} to ${isolated(name)}${inMonth(month)}`,
  back: 'The assigned amount is as it was.',
  failed: "The assigned amount couldn't be changed back.",
});

export const autoWords = (adds: Record<string, number>, month: string, failed: Failed = null): UndoWords => {
  const amounts = Object.values(adds);
  return {
    done: `${iqd(amounts.reduce((a, b) => a + b, 0))} ${isDone('assigned', failed)} to ${count(amounts.length, 'category', 'categories')}${inMonth(month)}`,
    back: 'The assigned amounts are as they were.',
    failed: "The assigned amounts couldn't be changed back.",
  };
};

export const movedWords = (amount: number, from: string, to: string, month: string, failed: Failed = null): UndoWords => ({
  done: `${iqd(amount)} ${isDone('moved', failed)} from ${isolated(from)} to ${isolated(to)}${inMonth(month)}`,
  back: 'The money is back where it was.',
  failed: "The move couldn't be undone.",
});

/** `into`: the category that it was merged into. `failed`: how far it came, when a request failed. */
export function categoryWords(name: string, into: string | null, failed: Failed = null): UndoWords {
  const what = `Category ${isolated(name)}`;
  const past = into === null ? 'deleted' : `merged into ${isolated(into)}`;
  return {
    done: `${what} ${failed === 'partly' ? `is only partly ${past}` : isDone(past, failed)}`,
    back: `${what} is back.`,
    failed: `The category ${isolated(name)} couldn't be brought back.`,
  };
}
/** Nothing when all of it is back. */
export const categoryBackText = (name: string, changed: number): string | undefined =>
  changed ? `Category ${isolated(name)} is back. ${count(changed, 'payment')} ${changed === 1 ? 'stays as it is' : 'stay as they are'}: changed meanwhile.` : undefined;

export const groupWords = (name: string, failed: Failed = null): UndoWords => ({
  done: `Group ${isolated(name)} ${isDone('deleted', failed)}`,
  back: `Group ${isolated(name)} is back.`,
  failed: `The group ${isolated(name)} couldn't be brought back.`,
});
