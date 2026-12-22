import { normaliseText } from '../search';
import { captureTokens } from './text';
import type { CaptureAction, CaptureToken, Guess, NameRange } from './types';

// These word lists are assumptions: nobody has checked them against a real message from any payment app. They only
// prefill the form and hold messages back. What is entered without asking depends on taught wording, never on a guess.

const wordSet = (words: string[]) => new Set(words.map(normaliseText));

const STOP_WORDS = [
  'declined', 'failed', 'rejected', 'refused', 'cancelled', 'canceled', 'reversed', 'unsuccessful', 'insufficient',
  'pending', 'request', 'requested', 'unable',
  'مرفوض', 'رفض', 'فشل', 'فشلت', 'ملغي', 'الغاء', 'معلق', 'لم تتم', 'لم يتم', 'غير ناجح', 'غير كاف',
].map(normaliseText);
/** Kurdish words with any ending; the last may be written as one word. */
const STOP_STARTS = ['ڕەتكرا', 'رەتكرا', 'هەڵوەش', 'سەركەوتوو نەبوو', 'سەركەوتوونەبوو'].map(normaliseText);

const OUT = wordSet(['paid', 'spent', 'sent', 'purchase', 'payment', 'debited', 'withdrawn', 'دفع', 'شراء', 'خصم', 'ارسال', 'سحب', 'نێردرا', 'کڕین', 'درا']);
const IN = wordSet(['received', 'credited', 'deposit', 'استلام', 'استلمت', 'ايداع', 'وەرگیرا']);
const REFUND = wordSet(['refund', 'refunded', 'استرداد', 'استرجاع']);
const BALANCE = wordSet(['balance', 'رصيد', 'الرصيد', 'رصيدك', 'باڵانس']);

const BEFORE_NAME = wordSet(['at', 'to', 'from', 'لدي', 'الي', 'من', 'بۆ', 'لە']);
const AFTER_NAME = wordSet(['on', 'ref', 'balance', 'via', 'card', 'رصيد', 'في']);
const MAX_GUESSED_NAME = 4;
const BALANCE_REACH = 3;

const HAS_LETTER = /\p{L}/u;

/** The letters of a text as ` word word `, so that `❌Declined` and `payment/failed` are found too. */
const lettersOf = (tokens: CaptureToken[]) => ` ${tokens.map((t) => t.norm).join(' ').replace(/[^\p{L}]+/gu, ' ').trim()} `;

/** Whether the message may be about a payment that did not go through. */
export function hasStopWord(text: string): boolean {
  const words = lettersOf(captureTokens(text));
  return STOP_WORDS.some((w) => words.includes(` ${w} `)) || STOP_STARTS.some((w) => words.includes(` ${w}`));
}

function guessAction(tokens: CaptureToken[]): CaptureAction | null {
  const words = lettersOf(tokens).trim().split(' ');
  const has = (list: Set<string>) => words.some((w) => list.has(w));
  if (has(REFUND)) return 'refund';
  if (has(OUT) === has(IN)) return null;
  return has(OUT) ? 'spent' : 'money_in';
}

/** The words after the first "at", "to" or "from" that has a name behind it. */
function guessName(tokens: CaptureToken[]): NameRange | null {
  for (let i = 0; i < tokens.length; i++) {
    if (!BEFORE_NAME.has(tokens[i].norm) || tokens[i].endsClause) continue;
    let to = i;
    while (to - i < MAX_GUESSED_NAME && (to === i || !tokens[to].endsClause)) {
      const next = tokens[to + 1];
      if (next?.kind !== 'word' || !HAS_LETTER.test(next.norm) || AFTER_NAME.has(next.norm)) break;
      to++;
    }
    if (to > i) return { from: i + 1, to };
  }
  return null;
}

/** Prefills the form for wording that was never taught. Null where the message does not say. */
export function guessMessage(text: string): Guess {
  const tokens = captureTokens(text);
  const name = guessName(tokens);

  let sawBalance = false;
  /** Tokens since a balance word on this line. */
  let sinceBalance = Infinity;
  const amounts: number[] = [];
  for (const t of tokens) {
    sinceBalance = t.kind === 'newline' ? Infinity : sinceBalance + 1;
    if (BALANCE.has(t.norm)) {
      sawBalance = true;
      sinceBalance = 0;
    } else if (t.amountIndex !== undefined && sinceBalance > BALANCE_REACH) amounts.push(t.amountIndex);
  }

  const action = sawBalance && amounts.length === 0 ? 'ignore' : guessAction(tokens);
  return { action, amountIndex: amounts.length === 1 ? amounts[0] : null, name };
}
