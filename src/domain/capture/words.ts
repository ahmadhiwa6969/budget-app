import { normaliseText } from '../search';
import { captureTokens, hasUnreadAmount, isArrow, isHiddenWeekday } from './text';
import type { CaptureAction, CaptureToken, Guess, NameRange } from './types';

// These word lists are assumptions: nobody has checked them against a real message from any payment app. They only
// prefill the form and hold messages back. What is entered without asking depends on taught wording, never on a guess.

const wordSet = (words: string[]) => new Set(words.map(normaliseText));

// Stop words are written in the letters of `foldStopLetters`. An unneeded question costs little and a missed decline
// does not, so the Arabic and Kurdish ones match with any ending. Every repeat below is a single optional part.
const STOP_ENGLISH = [
  'declined', 'failed', 'rejected', 'refused', 'cancelled', 'canceled', 'reversed', 'unsuccessful', 'insufficient',
  'pending', 'request', 'requested', 'unable', 'reversal', 'cancellation', 'failure', 'denied', 'decline', 'voided', 'not completed',
];
const STOP_ARABIC_STARTS = [
  'مرفوض', 'رفض', 'فشل', 'ملغي', 'ملغا', 'معلق', 'لم تتم', 'لم يتم', 'غير ناجح', 'غير كاف',
  'لم تكتمل', 'لم يكتمل', 'غير مكتمل', 'تعذر',
];
/** Whole words, because longer ones mean something else: الغاز is gas. */
const STOP_ARABIC_WORDS = ['الغاء', 'الغاؤه', 'الغاؤها', 'الغائه', 'الغائها', 'الغي', 'الغيت'];
/** "And" or "so", then "by" or "for", then "the", as in وفشل or بالغاء. */
const ARABIC_PREFIX = '[وف]?[بل]?(?:ال)?';
const STOP_KURDISH_STARTS = [
  'رهت ?(?:ده)?كر', // rejected, was or is being
  'ههل ?(?:ده)?وهش', // cancelled, was or is being
  'سهركهوتوو? ?(?:نهبوو|نيه|نييه)', // was not or is not successful
  'سهرنهكهوت',
  'ناسهركهوت',
  'شكستي ?هێنا', // failed
  'ئهنجام ?نهدرا', // was not carried out
];
const STOP = new RegExp(
  ` (?:(?:${STOP_ENGLISH.join('|')}) ` +
    `|${ARABIC_PREFIX}(?:${STOP_ARABIC_STARTS.join('|')}|(?:${STOP_ARABIC_WORDS.join('|')}) )` +
    `|${STOP_KURDISH_STARTS.join('|')})`,
);

/** Kurdish letters that are often typed without their mark, or as the Arabic letter. */
const foldStopLetters = (s: string) => s.replace(/[ەھ]/g, 'ه').replace(/ڕ/g, 'ر').replace(/ڵ/g, 'ل');

const OUT = wordSet(['paid', 'spent', 'sent', 'purchase', 'payment', 'debited', 'withdrawn', 'دفع', 'شراء', 'خصم', 'ارسال', 'سحب', 'نێردرا', 'کڕین', 'درا']);
const IN = wordSet(['received', 'credited', 'deposit', 'استلام', 'استلمت', 'ايداع', 'وەرگیرا']);
const REFUND = wordSet(['refund', 'refunded', 'استرداد', 'استرجاع']);
const BALANCE = wordSet(['balance', 'رصيد', 'الرصيد', 'رصيدك', 'باڵانس']);

/** The first amount after one of these is not the payment. */
const FEE = wordSet(['fee', 'fees', 'رسوم', 'الرسوم', 'عمولة', 'العمولة']);

const BEFORE_NAME = wordSet(['at', 'to', 'from', 'لدي', 'الي', 'من', 'بۆ', 'لە']);
const AFTER_NAME = wordSet(['on', 'ref', 'balance', 'via', 'card', 'رصيد', 'في']);
const MAX_GUESSED_NAME = 4;
/** How many tokens after a balance or fee word its amount can stand. */
const AMOUNT_REACH = 3;

const HAS_LETTER = /\p{L}/u;

/** The shape keeps marks and letter forms; the word lists do not. */
const wordOf = (t: CaptureToken) => normaliseText(t.norm);
/** Also with "and" attached, as in والرصيد. */
const isIn = (list: Set<string>, word: string) => list.has(word) || (word.startsWith('و') && list.has(word.slice(1)));

/** The letters of a text as ` word word `, so that `❌Declined` and `payment/failed` are found too. */
const lettersOf = (tokens: CaptureToken[]) => ` ${normaliseText(tokens.map((t) => t.norm).join(' ')).replace(/[^\p{L}]+/gu, ' ').trim()} `;

/** Whether the message may be about a payment that did not go through. */
export function hasStopWord(text: string): boolean {
  return STOP.test(foldStopLetters(lettersOf(captureTokens(text))));
}

const hasWord = (tokens: CaptureToken[], ...lists: Set<string>[]) =>
  lettersOf(tokens).trim().split(' ').some((w) => lists.some((list) => isIn(list, w)));
const hasDirection = (tokens: CaptureToken[]) => hasWord(tokens, OUT, IN, REFUND);

function guessAction(tokens: CaptureToken[]): CaptureAction | null {
  const has = (list: Set<string>) => hasWord(tokens, list);
  if (has(REFUND)) return 'refund';
  if (has(OUT) === has(IN)) return null;
  return has(OUT) ? 'spent' : 'money_in';
}

/**
 * The words after the first "at", "to" or "from" that has a name behind it. None when a hidden weekday follows them:
 * in `إلى علي جمعة ••/••` it can be the last name, and علي alone would be another person.
 */
function guessName(text: string, tokens: CaptureToken[]): NameRange | null {
  for (let i = 0; i < tokens.length; i++) {
    if (!BEFORE_NAME.has(wordOf(tokens[i])) || tokens[i].endsClause) continue;
    // `at «Hiwa»`: the name stands between the guillemets.
    const from = isArrow(tokens[i + 1]) ? i + 2 : i + 1;
    let to = from - 1;
    while (to - from + 1 < MAX_GUESSED_NAME && (to < from || !tokens[to].endsClause)) {
      const next = tokens[to + 1];
      if (next?.kind !== 'word' || !HAS_LETTER.test(next.norm) || AFTER_NAME.has(wordOf(next))) break;
      to++;
    }
    if (to >= from) return isHiddenWeekday(text, tokens[to + 1]) ? null : { from, to };
  }
  return null;
}

/** What the word before each amount says it is, by the place of the amount. `other` can be the payment. */
function amountRoles(tokens: CaptureToken[]): { roles: ('balance' | 'fee' | 'other')[]; sawBalance: boolean } {
  let sawBalance = false;
  /** The balance or fee word whose amount has not come yet, and the tokens since. */
  let label: 'balance' | 'fee' | null = null;
  let since = 0;
  const roles: ('balance' | 'fee' | 'other')[] = [];
  for (const t of tokens) {
    since++;
    const word = wordOf(t);
    if (t.amountIndex !== undefined) {
      roles[t.amountIndex] = label !== null && since <= AMOUNT_REACH ? label : 'other';
      label = null;
    } else if (isIn(BALANCE, word) || isIn(FEE, word)) {
      label = isIn(BALANCE, word) ? 'balance' : 'fee';
      sawBalance ||= label === 'balance';
      since = 0;
    } else if (t.kind === 'newline' || hasDirection([t])) label = null;
    if (t.endsClause) label = null;
  }
  return { roles, sawBalance };
}

/** Prefills the form for wording that was never taught. Null where the message does not say. */
export function guessMessage(text: string): Guess {
  const tokens = captureTokens(text);
  const { roles, sawBalance } = amountRoles(tokens);
  const isOnlyBalance = sawBalance && roles.every((r) => r === 'balance') && !hasDirection(tokens);
  // With a fee and another amount, the message does not say whether one includes the other.
  const isClear = !roles.includes('fee') && roles.filter((r) => r === 'other').length === 1;
  return { action: isOnlyBalance ? 'ignore' : guessAction(tokens), amountIndex: isClear ? roles.indexOf('other') : null, name: guessName(text, tokens) };
}

/** "Amount" and "of", which say that a number is one. */
const AMOUNT = wordSet(['amount', 'of', 'قدره', 'بقيمة', 'قيمة', 'مبلغ', 'بمبلغ', 'المبلغ', 'بڕی', 'بڕ']);
/** Kurdish has the verb after the amount. */
const VERB_AFTER = wordSet(['درا', 'نێردرا', 'وەرگیرا', 'کڕین']);
/** Digits alone, as an amount without a currency or separators is stored. */
const BARE_NUMBER = /^[0-9•]{1,9}$/;

/** `Paid ••••• at Hiwa`: a number where the payment stands. */
function hasHiddenPayment(text: string, tokens: CaptureToken[]): boolean {
  const says = (t: CaptureToken | undefined, ...lists: Set<string>[]) => t !== undefined && lists.some((l) => isIn(l, wordOf(t)));
  return tokens.some((t, i) => {
    if (t.kind !== 'number' || !BARE_NUMBER.test(normaliseText(text.slice(t.start, t.end)))) return false;
    const before = tokens.at(i - 1);
    return (i > 0 && !before!.endsClause && says(before, OUT, IN, REFUND, AMOUNT)) || (!t.endsClause && says(tokens.at(i + 1), VERB_AFTER));
  });
}

/**
 * Whether the amount at this place can be taught as the payment. Not a balance or a fee, and nothing at all while
 * another amount of the message, which may be the payment, is hidden, in words or in a form that cannot be read.
 */
export function canTeachAmount(text: string, index: number): boolean {
  const tokens = captureTokens(text);
  return amountRoles(tokens).roles[index] === 'other' && !hasUnreadAmount(text) && !hasHiddenPayment(text, tokens);
}
