import { normaliseText } from '../search';
import { captureTokens, findAmounts, hasUnreadAmount, isArrow, isHiddenWeekday, isNumberWord, otherNumbers } from './text';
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

/** Before the place of the payment; it wins over the others. */
const AT = wordSet(['at', 'لدي', 'عند', 'لای', 'لەلای']);
const BEFORE_NAME = new Set([...AT, ...wordSet(['to', 'from', 'الي', 'من', 'بۆ', 'لە'])]);
/** The owner's own card or account, which is never who was paid. */
const OWN = /^(?:your|my|cards?|accounts?|acct|a\/c|wallets?|و?[بل]?(?:ال)?(?:بطاق|حساب|محفظ)\p{L}*|(?:كارت|ه[ەه]ژمار|حيساب|حساب|جزدان)\p{L}*)$/u;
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
 * The words after "at", or else after the first "to" or "from", that has a name behind it. The owner's own card or
 * account is no name. None when a hidden weekday follows them: in `إلى علي جمعة ••/••` it can be the last name, and علي
 * alone would be another person.
 */
function guessName(text: string, tokens: CaptureToken[]): NameRange | null {
  return nameAfter(AT, text, tokens) ?? nameAfter(BEFORE_NAME, text, tokens) ?? null;
}

/** Null when there is a name that cannot be read; undefined when there is none. */
function nameAfter(words: Set<string>, text: string, tokens: CaptureToken[]): NameRange | null | undefined {
  for (let i = 0; i < tokens.length; i++) {
    if (!words.has(wordOf(tokens[i])) || tokens[i].endsClause) continue;
    // `at «Hiwa»`: the name stands between the guillemets.
    const from = isArrow(tokens[i + 1]) ? i + 2 : i + 1;
    let to = from - 1;
    while (to - from + 1 < MAX_GUESSED_NAME && (to < from || !tokens[to].endsClause)) {
      const next = tokens[to + 1];
      if (next?.kind !== 'word' || !HAS_LETTER.test(next.norm)) break;
      const word = wordOf(next);
      if (AFTER_NAME.has(word) || BEFORE_NAME.has(word) || OWN.test(word)) break;
      to++;
    }
    if (to >= from) return isHiddenWeekday(text, tokens[to + 1]) ? null : { from, to };
  }
  return undefined;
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

// ---------- What may be taught ----------

/** Only these keep an amount from being taught. They do not change what the form fills in. */
const REMAINING = wordSet([
  'remaining', 'remainder', 'available', 'left', 'total', 'after', 'المتبقي', 'متبقي', 'الباقي', 'باقي', 'المتاح', 'متاح', 'المتوفر', 'متوفر',
  'المجموع', 'مجموع', 'الاجمالي', 'اجمالي', 'بعد', 'ماوە', 'ماوەتەوە', 'بەردەست', 'کۆی', 'کۆ', 'دوای', 'پاش',
]);
/** More words for a payment. Whether they also prefill the action is for real samples to show. */
const PAID = wordSet([
  'pay', 'charged', 'deducted', 'bought', 'purchased', 'transferred', 'transfer', 'withdrawal', 'دفعت', 'صرفت', 'سحبت', 'ارسلت', 'حولت', 'تحويل', 'حوالة', 'پارەدان', 'خەرج',
]);
/** `Amount: IQD 25,000` on a line of its own is the payment. */
const AMOUNT = wordSet(['amount', 'مبلغ', 'بمبلغ', 'المبلغ', 'بڕی', 'بڕ']);
/** Kurdish has the verb after the amount, also after `25,000 د.ع.` with its dot. */
const VERB_AFTER = wordSet(['درا', 'نێردرا', 'وەرگیرا', 'کڕین']);

// What stands right before a number that is no amount, in the letters of `lettersBefore`.
const NOT_LETTER = '(?<!\\p{L})';
const NAMED_NUMBER = new RegExp(
  `${NOT_LETTER}(?:ref|reference|id|no|nr|number|txn|trx|rrn|auth|ending(?: (?:in|with))?|ends (?:in|with)` +
    '|ب?(?:ال)?رقم(?: \\p{L}+)?|(?:ال)?مرجع(?:ي)?|(?:ال)?منتهيه ب|تنتهي ب|ژماره(?:ي)?(?: \\p{L}+)?|ژ)$',
  'u',
);
const CARD_WORD = new RegExp(`${NOT_LETTER}(?:cards?|accounts?|acct|visa|mastercard|(?:ال)?بطاق\\p{L}*|(?:ال)?حساب\\p{L}*|كارت\\p{L}*|ههژمار\\p{L}*)$`, 'u');
/** `****1234`, `x1234`. */
const STARRED = /(?:[*#]|(?<!\p{L})x{1,4})$/iu;
/** `AB12CD34`: letters are written onto a reference. */
const LETTERS_ONTO = /[A-Za-z][A-Za-z0-9•]*[-_/]?$/;

const lettersBefore = (text: string, at: number) =>
  normaliseText(text.slice(Math.max(0, at - 40), at)).replace(/[ەھ]/g, 'ه').replace(/ـ/g, '').replace(/[\s.:#()-]+$/, '');

const isBreak = (t: CaptureToken) => t.kind === 'newline' || (t.kind === 'word' && !HAS_LETTER.test(t.norm) && !/[#\p{N}]/u.test(t.norm) && !isArrow(t));

/** The tokens of the clause that token `at` stands in, and its position there. */
function clauseOf(tokens: CaptureToken[], at: number): { clause: CaptureToken[]; at: number } {
  const ends = (i: number) =>
    tokens[i].endsClause && !(tokens[i].kind === 'amount' && tokens[i + 1] && VERB_AFTER.has(wordOf(tokens[i + 1])));
  let from = at;
  while (from > 0 && !isBreak(tokens[from - 1]) && !ends(from - 1)) from--;
  let to = at;
  while (to < tokens.length - 1 && !ends(to) && !isBreak(tokens[to + 1])) to++;
  return { clause: tokens.slice(from, to + 1), at: at - from };
}

/** `Cafe 11`, `Branch Two`: a small number that ends a name. */
function endsName(tokens: CaptureToken[], at: number): boolean {
  const { clause, at: i } = clauseOf(tokens, at);
  const before = clause.at(i - 1);
  const next = clause.at(i + 1);
  if (i === 0 || before!.kind !== 'word' || !HAS_LETTER.test(before!.norm)) return false;
  if ([OUT, IN, REFUND, PAID, BALANCE, FEE, REMAINING, AMOUNT, BEFORE_NAME].some((list) => isIn(list, wordOf(before!))) || isNumberWord(before!)) return false;
  return i === clause.length - 1 || next!.kind !== 'word' || AFTER_NAME.has(wordOf(next!)) || BEFORE_NAME.has(wordOf(next!));
}

/**
 * The numbers besides the amounts. `amount`: one of them may be the payment, written without a currency or in words.
 * `small`: there is only one that ends a name. `none`: each is known to be a date, a time, a card or a reference.
 */
function otherNumbersOf(text: string, tokens: CaptureToken[], amountDigits: number): 'none' | 'small' | 'amount' {
  let isSmall = false;
  for (const n of otherNumbers(text)) {
    if (n.isDate) continue;
    const written = text.slice(Math.max(0, n.start - 20), n.start);
    if (text[n.end] === '%') continue;
    // `ID 25000`, or a number after `#`, `*` or `x`: as long as the amount, it may be the payment itself, with or without decimals.
    const couldBeIt = n.digits === amountDigits || n.digits === amountDigits + 2;
    if (!couldBeIt && STARRED.test(written)) continue;
    const onto = LETTERS_ONTO.exec(written)?.[0];
    if (onto && !couldBeIt && !hasWord(captureTokens(onto), OUT, IN, REFUND, PAID, AMOUNT)) continue;
    const before = lettersBefore(text, n.start);
    if (!couldBeIt && NAMED_NUMBER.test(before)) continue;
    // `card 5000` can be the end of a card number and an amount: which one, only another amount can tell.
    if (n.isBare && n.digits === 4 && amountDigits !== 4 && CARD_WORD.test(before)) continue;
    const next = tokens.find((t) => t.start >= n.end);
    // Too long for an amount, unless a small unit follows.
    if (n.digits >= 8 && n.digits !== amountDigits && /^[0-9• ]+$/.test(text.slice(n.start, n.end)) && next?.kind !== 'word') continue;
    const at = tokens.findIndex((t) => t.start === n.start && t.end === n.end);
    if (n.digits > 2 || !n.isBare || at < 0 || !endsName(tokens, at)) return 'amount';
    isSmall = true;
  }
  for (const [i, t] of tokens.entries()) {
    if (!isNumberWord(t)) continue;
    if (!endsName(tokens, i)) return 'amount';
    isSmall = true;
  }
  return isSmall ? 'small' : 'none';
}

/**
 * Whether the amount at this place is certain to be the payment, so that its wording can be taught: its own clause says
 * that something was paid, and nothing of a balance, a rest or a fee; or it is the only number of the message, apart
 * from dates, times, cards and references that are known as such. Never while another number, hidden or in words, may
 * be the payment.
 */
export function canTeachAmount(text: string, index: number): boolean {
  const amounts = findAmounts(text);
  const tokens = captureTokens(text);
  const place = tokens.findIndex((t) => t.amountIndex === index);
  if (place < 0 || amountRoles(tokens).roles[index] !== 'other' || hasUnreadAmount(text)) return false;
  const others = otherNumbersOf(text, tokens, amounts[index].number.split(/[.٫]\p{N}{1,2}$/u)[0].replace(/[^\p{N}]/gu, '').length);
  if (others === 'amount') return false;

  const { clause, at } = clauseOf(tokens, place);
  const saysPaid = hasWord(clause, OUT, IN, REFUND, PAID) || (at === 1 && isIn(AMOUNT, wordOf(clause[0])));
  if (saysPaid && !hasWord(clause, BALANCE, FEE, REMAINING)) return true;

  const isOnly = others === 'none' && amounts.every((a, i) => i === index || !/[1-9١-٩۱-۹]/.test(a.number));
  return isOnly && !hasWord(clause.slice(0, at), REMAINING);
}
