import { CURRENCIES } from '../currency';
import { normaliseText } from '../search';
import type { AmountOption, AmountToken, CaptureCurrency, CaptureToken, NameRange, Reading } from './types';

// Reads texts that CaptureGate.kt has filtered: digits outside the money amounts are `•`. The currency markers, the
// distances to them and the number forms are the gate's, so change both together.

// ---------- Characters ----------

const MASK = '•';
/** Stands for an amount that was read. From the private use area, so no ordinary text has it. */
const AMOUNT_MARK = '\uE001';
const CAPTURE_CURRENCIES: CaptureCurrency[] = ['IQD', 'USD'];
/** Zero-width characters, and letters and symbols that look like a space. */
const INVISIBLE = '\\u00AD\\u200B-\\u200F\\u2060-\\u2064\\uFEFF\\u2800\\u115F\\u1160\\u3164\\uFFA0';
const INVISIBLES = new RegExp(`[${INVISIBLE}]`, 'g');
/** Ordinary punctuation. Signs, symbols and emoji are not in it: they can show the direction or a failure. */
const PUNCTUATION = '.,;:!?…،؛؟٬٫"\'`‘’‚“”„()\\[\\]{}';
/** Quotes, but also arrows, so the shape always shows them: `Ali» Sara` is not `Ali« Sara`. */
const ARROWS = '«»‹›';
const LINE_BREAK = '\\n\\r\\v\\f\\u0085\\u2028\\u2029';

/** The text with ASCII digits, at the same length. */
const asciiDigits = (s: string) =>
  s.replace(/[٠-٩۰-۹]/g, (d) => String((d.charCodeAt(0) - (d < '۰' ? 0x0660 : 0x06f0)) % 10));

// ---------- One number ----------

/** Integer minor units, or null when the currency cannot hold the decimals or the amount is zero. */
function toMinor(whole: string, fraction: string, currency: CaptureCurrency): number | null {
  const { decimals } = CURRENCIES[currency];
  const used = fraction.replace(/0+$/, '');
  if (used.length > decimals) return null;
  return Number(whole + used.padEnd(decimals, '0')) || null;
}

const PLAIN = /^(0|[1-9]\d{0,11})(?:[.٫](\d+))?$/;
const GROUPED = /^([1-9]\d{0,2}(?:(?:,\d{3}){1,3}|(?:٬\d{3}){1,3}|(?:،\d{3}){1,3}|(?:[\u00A0\u202F]\d{3}){1,3}))(?:[.٫](\d+))?$/;
const DOT_GROUPED = /^[1-9]\d{0,2}(?:\.\d{3}){2,3}$/;
const SPACE_GROUPED = /^([1-9]\d{0,2}(?:[ \u00A0\u202F]\d{3}){1,3})(?:[.٫](\d+))?$/;
/** `25.000`: thousands or decimals. */
const ONE_DOT_THREE = /^(\d{1,3})\.(\d{3})$/;
const COMMA_DECIMALS = /^(0|[1-9]\d{0,2}),(\d{2})$/;

/** Every amount that `number` can mean, and whether there is only one way to read it. */
export function readAmount(number: string, currency: CaptureCurrency): { options: AmountOption[]; sure: boolean } {
  const n = asciiDigits(number);
  const options: AmountOption[] = [];
  const add = (reading: Reading, whole: string, fraction = '') => {
    const minor = toMinor(whole.replace(/\D/g, ''), fraction, currency);
    if (minor !== null) options.push({ minor, reading });
  };

  const oneDot = ONE_DOT_THREE.exec(n);
  if (oneDot) {
    const [, whole, rest] = oneDot;
    if (!whole.startsWith('0')) add('thousands', whole + rest);
    if (whole === '0' || !whole.startsWith('0')) add('decimals', whole, rest);
    return { options, sure: false };
  }
  const plain = PLAIN.exec(n) ?? GROUPED.exec(n);
  if (plain) add('plain', plain[1], plain[2]);
  else if (DOT_GROUPED.test(n)) add('plain', n);
  if (options.length > 0) return { options, sure: true };

  const spaced = plain ? null : SPACE_GROUPED.exec(n);
  if (spaced) add('thousands', spaced[1], spaced[2]);
  const comma = COMMA_DECIMALS.exec(n);
  if (comma) add('decimals', comma[1], comma[2]);
  return { options, sure: false };
}

// ---------- The amounts of a message ----------

const SPACE = '[ \\u00A0\\u202F]';
const SEPARATOR = "[.,٬،٫'\\u00A0\\u202F]";
/** A run of digits with its separators, or groups of three split by single spaces. */
const NUMBER = new RegExp(
  `(?<![0-9][:/-])[0-9]{1,3}(?: [0-9]{3}(?![0-9]))+(?:[.٫](?:[0-9]{1,2}|000))?(?!${SEPARATOR}?[0-9])|[0-9]+(?:${SEPARATOR}[0-9]+)*`,
  'g',
);
const THOUSANDS = /^[1-9]\d{0,2}(?:(?:,\d{3}){1,3}|(?:٬\d{3}){1,3}|(?:،\d{3}){1,3})(?:[.٫]\d+)?$/;

const LATIN = '[A-Za-z\\u00C0-\\u024F]';
/** Exported for the test that compares it with CaptureGate.kt. */
export const MARKERS = 'IQD|USD|US\\$|\\$|د\\.ع\\.?|دينار|دینار|دولار|دۆلار';
const MARKER = new RegExp(`(?<!${LATIN})(?:${MARKERS})(?!${LATIN})`, 'gi');
const USD_MARKER = /\$|USD|دولار|دۆلار/i;

const SIGN = `(?:[-−+]${SPACE}{0,2})?`;
const BEFORE_MARKER = new RegExp(`^${SPACE}?$`);
const AFTER_MARKER = new RegExp(`^[ \\u00A0\\u202F:]{0,2}${SIGN}$`);
/** `Amount (IQD): 5000`; then a number before the bracket counts as one beside the marker. */
const AFTER_BRACKETED_MARKER = new RegExp(`^[)\\]]${SPACE}?:${SPACE}{0,2}${SIGN}$`);
const BEFORE_BRACKETED_MARKER = new RegExp(`^${SPACE}?[(\\[]$`);

/** What may stand between two things that are right beside each other. A shape shows only the arrows. */
const GAP = `[\\s\\u0085${INVISIBLE}${PUNCTUATION}${ARROWS}]*`;
const NUMBER_BEFORE = new RegExp(`[0-9${MASK}]${GAP}$`);
const NUMBER_AFTER = new RegExp(`^${GAP}[0-9${MASK}]`);
const SIGNED_GAP = `[\\s\\u0085${INVISIBLE}${PUNCTUATION}${ARROWS}+−\\u2010-\\u2015-]*`;
/** The same on one line. */
const LINE_GAP = `[ \\t\\u00A0\\u202F${INVISIBLE}${PUNCTUATION}${ARROWS}+−\\u2010-\\u2015-]*`;
const HIDDEN_BEFORE = new RegExp(`${MASK}${SIGNED_GAP}$`);
const HIDDEN_AFTER = new RegExp(`^${SIGNED_GAP}${MASK}`);

/** A bracket that opens right before an amount or closes right after it: `(25,000 IQD)` can mean minus. */
const OPENS_BEFORE = new RegExp(`[(\\[{]${SIGNED_GAP}$`);
const CLOSES_AFTER = new RegExp(`^${SIGNED_GAP}[)\\]}]`);

/** The gate's month names, in the letters of `normaliseText` with ه for ە. Exported for the test that compares them. */
export const MONTHS =
  'jan(?:uary)?|feb(?:ruary)?|mar(?:ch)?|apr(?:il)?|may|june?|july?|aug(?:ust)?|sept?(?:ember)?|oct(?:ober)?' +
  '|nov(?:ember)?|dec(?:ember)?' +
  '|(?:كانون|تشرين)(?: ال(?:اول|ثاني))?|شباط|اذار|نيسان|ايار|حزيران|تموز|اب|ايلول' +
  '|يناير|فبراير|مارس|ابريل|مايو|يونيو|يوليو|اغسطس|سبتمبر|اكتوبر|نوفمبر|ديسمبر' +
  '|(?:كانوو?ني|تشريني)(?: (?:يهكهم|دوو?هم))?|شوبات|ئازار|ئادار|مارت|ئايار|حوزهيران|تهموو?ز|ئاب|ئهيلوو?ل';
/** Spellings that the gate does not know. */
const MORE_MONTHS = 'تهمموو?ز|(?:كانوو?ني|تشريني) دووههم';
const MONTH = `(?:${MONTHS}|${MORE_MONTHS})`;
const ENDS_WITH_MONTH = new RegExp(`(?<!\\p{L})${MONTH}[\\s./'‘’,،+−-]*$`, 'u');
const JOINED_TO_DATE = /[/.'‘’]$/;

/** `••/Dec/26 500 IQD` is 500, not 26,500: the first group of a number split by spaces can belong to a date. */
function followsDate(before: string): boolean {
  if (JOINED_TO_DATE.test(before)) return true;
  return ENDS_WITH_MONTH.test(wordLetters(before));
}

/** The words of a text in one spelling, for comparing with the word lists here. */
const wordLetters = (s: string) => normaliseText(s.replace(INVISIBLES, '')).replace(/[ەھ]/g, 'ه');

// Words beside an amount that change what it is worth. They are written in the letters of `wordLetters`. These lists
// are assumptions too, so a word more costs a question and a word less can cost a wrong amount.

const NO_LETTER = '(?!\\p{L})';
const AND = '(?:و|and|&)';
/** The endings of الف are spelled out, because الفرات is the Euphrates. */
const SCALE_WORD =
  '(?:thousands?|hundreds?|millions?|billions?|trillions?|mln|mil|lakhs?|crores?' +
  '|[وف]?[بل]?(?:ال)?(?:الف(?:ا|ي|ين|ان|ات)?|الاف|الوف|ملايين|(?:مليون|مليار|بليون)\\p{L}{0,3}|مئه|مائه|مئات|مئتين|مائتين)' +
  '|(?:ههزار|هزار|مليۆن)\\p{L}{0,3}|سهد)';
/** Written numbers, which count only when "and" joins them to the amount: `1,000 دينار وخمسمائة`. */
const NUMBER_WORD =
  '(?:(?:(?:ثلاث|اربع|خمس|ست|سبع|ثمان|تسع)(?:ه|ي|يه)? ?)?(?:مائه|مئه|ميه|مائتان|مئتان|ميتين|مائتا|مئتا)' +
  '|(?:ثلاث|اربع|خمس|ست|سبع|ثمان|تسع|عشر)(?:ه|ون|ين|ي|يه)?' +
  '|(?:(?:يهك|دوو?|سێ|چوار|چار|پێنج|پێن|شهش|شهس|شه|حهوت|حهفت|ههشت|نۆ|نهه?) ?)?(?:سهد|ههزار)\\p{L}{0,2}' +
  '|يهك|دوو|سێ|چوار|پێنج|شهش|حهوت|ههشت|نۆ|ده|بيست|سي|چل|پهنجا|شهست|حهفتا|ههشتا|نهوهد' +
  '|يازده|دوازده|سيازده|سێزده|چوارده|پازده|پانزده|شازده|شانزده|حهڤده|حهفده|ههژده|نۆزده' +
  '|(?:one|two|three|four|five|six|seven|eight|nine|ten|eleven|twelve|(?:thir|four|fif|six|seven|eigh|nine)teen|twenty|thirty|forty|fifty|sixty|seventy|eighty|ninety))';
const PART_WORD = '(?:half|quarter|نصف|ربع|نيو)';
const SMALL_UNIT = '(?:cents?|سنتا?|فلسا?|سهنت)';
/** `25 ألف`, `2 million`, `5 and a half`, `5 and 50 cents`. The first letters can be an ending: دینار|ی. */
const SCALED_AFTER = new RegExp(
  `^\\p{L}{0,3}${SIGNED_GAP}(?:` +
    `(?:${AND}${SIGNED_GAP})?(?:${SCALE_WORD}${NO_LETTER}|[0-9${MASK}]{1,12}${SIGNED_GAP}${SMALL_UNIT}${NO_LETTER})` +
    `|${AND}${SIGNED_GAP}(?:(?:a )?${PART_WORD}|${NUMBER_WORD})${NO_LETTER})`,
  'u',
);
const CURRENCY_BETWEEN = `(?:(?:${MARKERS})\\p{L}{0,3}${SIGNED_GAP})?`;
/** `25 ألف و 500`, `25 ألف دينار و 500`, `خمسمائة و 50`. */
const SCALED_BEFORE = new RegExp(
  `(?<!\\p{L})(?:${SCALE_WORD}${NO_LETTER}${SIGNED_GAP}${CURRENCY_BETWEEN}(?:${AND}${SIGNED_GAP})?` +
    `|${NUMBER_WORD}${NO_LETTER}${SIGNED_GAP}${CURRENCY_BETWEEN}${AND}${SIGNED_GAP})$`,
  'iu',
);
/** A lone letter counts only on the line of the amount. `K-Mart`, `M&S` and `B2B` are names. */
const LETTER_AFTER = new RegExp(`^${LINE_GAP}(?:mn|bn|([kmb]))(?![-&'’]?[\\p{L}0-9${MASK}])(\\.)?`, 'iu');
const LETTER_BEFORE = new RegExp(`[0-9${MASK}] ?(?:k|m|mn|b|bn)${NO_LETTER}${LINE_GAP}(?:${AND}${LINE_GAP})?$`, 'iu');
const LAST_LINE = new RegExp(`[^${LINE_BREAK}]*$`);
/** `25 K.` can end a sentence; `5,000 IQD M. Ali` and `IQD 5,000 M. Ali` have an initial. */
const SMALL_NUMBER = /^[0-9]{1,3}(?:[.٫][0-9]+)?$/;
/**
 * `5,000 IQD x 3`: the payment is a multiple of the amount. Longer numbers end a card number: `x••••`.
 * A dot is a decimal point here, not part of a date: `x •.•` is a multiple too.
 */
const TIMES_AFTER = new RegExp(
  `^${LINE_GAP}(?:[x×*]${SPACE}?[0-9${MASK}]{1,3}(?![-/:]?[0-9${MASK}])|each${NO_LETTER})`,
  'iu',
);
const TIMES_BEFORE = new RegExp(`(?<![0-9${MASK}][-/:]?)[0-9${MASK}]{1,3}${SPACE}?[x×*]${LINE_GAP}$`, 'i');
const HIDDEN_SCALED = new RegExp(`${MASK} ?${SCALE_WORD}${NO_LETTER}`, 'u');

/** Whose dinar or dollar it is, when not Iraq's or the United States'. */
const NATIONALITY =
  '(?:kuwaiti|jordanian|bahraini|libyan|tunisian|algerian|serbian|canadian|australian|new zealand|hong kong|singapore|taiwan' +
  '|كويتي|اردني|بحريني|ليبي|تونسي|جزائري|صربي|كندي|استرالي|نيوزيلندي|هونغ|هونج|سنغافوري|تايواني' +
  '|كوهيتي|كوێتي|ئوردني|ئۆردني|بهحرهيني|توونسي|جهزائيري|سربي|كهنهدي|ئوسترالي|نيوزلهندي|هۆنگ|سهنگافوري|سينگاپووري)\\p{L}{0,3}';
const FOREIGN_AFTER = new RegExp(`^\\p{L}{0,3}${SIGNED_GAP}(?:ال)?${NATIONALITY}${NO_LETTER}`, 'u');
/** Upper case only for the codes that are not a dinar or dollar: some are English words. */
const CODE =
  '(?:KWD|JOD|BHD|LYD|TND|DZD|RSD|CAD|AUD|NZD|SGD|HKD|TWD|kwd|jod|bhd|lyd|tnd|dzd|rsd|cad|aud|nzd|sgd|hkd|twd' +
  '|BBD|BZD|BSD|BMD|BND|FJD|GYD|JMD|KYD|LRD|NAD|SBD|SRD|TTD|XCD|MKD|EUR|GBP|TRY|AED|SAR|QAR|OMR|EGP|SYP|LBP|IRR|YER|ILS' +
  '|CHF|SEK|NOK|DKK|PLN|CZK|HUF|RON|RUB|UAH|CNY|JPY|KRW|INR|PKR|BDT|THB|MYR|IDR|PHP|VND|ZAR|MAD|NGN|BRL|MXN)';
const CODE_AFTER = new RegExp(`^${SIGNED_GAP}${CODE}(?!${LATIN})`);
const CODE_BEFORE = new RegExp(`(?<!${LATIN})${CODE}${SIGNED_GAP}$`);

/**
 * Whether a word beside the amount multiplies it, adds to it or names another currency. `unscaled` is the number when
 * nothing stands between it and `after`, else null.
 */
function changesWorth(before: string, after: string, unscaled: string | null): boolean {
  const wordsBefore = wordLetters(before).slice(-80);
  // The space stays: letters right at the start are an ending of the currency word.
  const wordsAfter = (/^\s/.test(after) ? ' ' : '') + wordLetters(after).slice(0, 80);
  const letter = LETTER_AFTER.exec(after);
  const isInitial = letter !== null && letter[1] !== undefined && letter[2] !== undefined;
  const isScaleLetter = letter !== null && !(isInitial && !(unscaled !== null && SMALL_NUMBER.test(unscaled)));
  return (
    isScaleLetter ||
    LETTER_BEFORE.test(LAST_LINE.exec(before)![0]) ||
    SCALED_AFTER.test(wordsAfter) ||
    SCALED_BEFORE.test(wordsBefore) ||
    FOREIGN_AFTER.test(wordsAfter) ||
    CODE_AFTER.test(after) ||
    CODE_BEFORE.test(before) ||
    TIMES_AFTER.test(after) ||
    TIMES_BEFORE.test(before)
  );
}

type Found = {
  start: number;
  end: number;
  number: string;
  /** The nearest marker given to this number, and the text between when the marker comes first. */
  marker: { start: number; end: number; gap: string } | null;
  currencies: Set<CaptureCurrency>;
  sharesMarker: boolean;
};

/** An amount as the shape shows it: `{IQD}`, with its brackets and the sign between currency and number. */
type ShapedAmount = AmountToken & { norm: string };

function readAmounts(text: string): ShapedAmount[] {
  const ascii = asciiDigits(text);
  const numbers: Found[] = [...ascii.matchAll(NUMBER)].map((m) => ({
    start: m.index,
    end: m.index + m[0].length,
    number: m[0],
    marker: null,
    currencies: new Set(),
    sharesMarker: false,
  }));

  // A hidden number beside a currency or a scale word may be the real amount.
  let hiddenAmount = HIDDEN_SCALED.test(wordLetters(ascii));
  const claims: { left?: Found; right?: Found; marker: { start: number; end: number; gap: string } }[] = [];
  for (const m of ascii.matchAll(MARKER)) {
    const start = m.index;
    const end = start + m[0].length;
    if (HIDDEN_BEFORE.test(ascii.slice(0, start)) || HIDDEN_AFTER.test(ascii.slice(end))) hiddenAmount = true;

    const previous = numbers.filter((n) => n.end <= start).at(-1);
    const next = numbers.find((n) => n.start >= end);
    const gapBefore = previous ? ascii.slice(previous.end, start) : '';
    const gap = next ? ascii.slice(end, next.start) : '';
    const bracketed = next !== undefined && AFTER_BRACKETED_MARKER.test(gap);
    const left =
      previous && (BEFORE_MARKER.test(gapBefore) || (bracketed && BEFORE_BRACKETED_MARKER.test(gapBefore))) ? previous : undefined;
    const right = next && (bracketed || AFTER_MARKER.test(gap)) ? next : undefined;
    const currency = USD_MARKER.test(m[0]) ? 'USD' : 'IQD';
    for (const n of [left, right]) {
      n?.currencies.add(currency);
      if (n && left && right) n.sharesMarker = true;
    }
    claims.push({ left, right, marker: { start, end, gap } });
  }

  // `USD 1,250 IQD 5000`: the first currency can only belong to 1,250, which leaves IQD for 5000.
  let open = claims;
  while (open.length > 0) {
    const free = open.map((c) => ({ ...c, left: c.left?.marker ? undefined : c.left, right: c.right?.marker ? undefined : c.right }));
    const next = free.find((c) => !c.left !== !c.right) ?? free.find((c) => c.left);
    if (!next) break;
    (next.left ?? next.right)!.marker = next.marker;
    open = free.filter((c) => c !== next);
  }

  return numbers
    .filter((n) => n.marker || THOUSANDS.test(n.number))
    .map((n) => {
      const start = Math.min(n.start, n.marker?.start ?? n.start);
      const end = Math.max(n.end, n.marker?.end ?? n.end);
      const currency: CaptureCurrency | null = !n.marker
        ? null
        : USD_MARKER.test(ascii.slice(n.marker.start, n.marker.end))
          ? 'USD'
          : 'IQD';
      const read = currency ? readAmount(n.number, currency) : { options: [], sure: false };
      const besideNumber = NUMBER_BEFORE.test(ascii.slice(0, n.start)) || NUMBER_AFTER.test(ascii.slice(n.end));
      const alwaysAsk =
        (SPACE_GROUPED.test(n.number) && followsDate(ascii.slice(0, n.start))) || changesWorth(ascii.slice(0, start), ascii.slice(end), end === n.end ? n.number : null);
      const gap = n.marker && n.marker.start < n.start ? n.marker.gap : '';
      const sign = /[-−+]/.exec(gap)?.[0].replace('−', '-') ?? '';
      // In `Amount (IQD): 5000` the brackets belong to the currency.
      const opens = !/^[)\]]/.test(gap) && OPENS_BEFORE.test(ascii.slice(0, start));
      const closes = CLOSES_AFTER.test(ascii.slice(end));
      return {
        start,
        end,
        number: text.slice(n.start, n.end),
        currency,
        options: read.options,
        sure: read.sure && !besideNumber && !hiddenAmount && !n.sharesMarker && n.currencies.size === 1 && !alwaysAsk,
        alwaysAsk,
        norm: `${opens ? '(' : ''}${sign}{${currency ?? '?'}}${closes ? ')' : ''}`,
      };
    });
}

/** The money amounts of a stored text. An amount that may be wrong is never `sure`. */
export function findAmounts(text: string): AmountToken[] {
  return readAmounts(text).map(({ norm: _, ...amount }) => amount);
}

// ---------- Amounts that are not found, or cannot be read ----------

/** Currency words that are not the gate's, or stand alone, in the letters of `wordLetters`. */
const MONEY_WORD =
  '(?:iqd|usd|us\\$|\\$|د\\.ع|(?:دينار|دولار|دۆلار)\\p{L}{0,3}|دنانير|يورو\\p{L}{0,2}|dinars?|dollars?|euros?|pounds?)';
const WRITTEN_AMOUNT = new RegExp(
  `(?<!\\p{L})${SCALE_WORD}${NO_LETTER}` +
    `|(?<!\\p{L})[وفبل]{0,2}(?:ال)?${NUMBER_WORD}${SIGNED_GAP}${MONEY_WORD}${NO_LETTER}` +
    `|(?<!\\p{L})${MONEY_WORD}${SIGNED_GAP}${NUMBER_WORD}${NO_LETTER}` +
    // Two dinars, two dollars.
    `|(?<!\\p{L})(?:دينار|دولار)(?:ين|ان)${NO_LETTER}` +
    `|[0-9${MASK}]${LINE_GAP}${MONEY_WORD}${NO_LETTER}|(?<!\\p{L})${MONEY_WORD}${LINE_GAP}[0-9${MASK}]` +
    `|[0-9${MASK}] ?(?:k|m|mn|b|bn)(?![-&'’]?[\\p{L}0-9${MASK}])`,
  'u',
);
const FOREIGN_AMOUNT = new RegExp(
  `(?<!${LATIN})${CODE}${LINE_GAP}[0-9${MASK}]|[0-9${MASK}]${LINE_GAP}${CODE}(?!${LATIN})|[€£¥₺]${LINE_GAP}[0-9${MASK}]|[0-9${MASK}]${LINE_GAP}[€£¥₺]`,
);
const ZERO = /^[0.,٫٬]+$/;
const canBeRead = (t: AmountToken) =>
  ZERO.test(asciiDigits(t.number)) || (!t.alwaysAsk && CAPTURE_CURRENCIES.some((c) => (t.currency ?? c) === c && readAmount(t.number, c).options.length > 0));

/**
 * Whether the message has an amount that `findAmounts` does not find (in words, hidden, in another currency) or that no
 * reading gets right. It may be the payment, whatever the other amounts look like. An amount of zero is not one.
 */
export function hasUnreadAmount(text: string): boolean {
  const amounts = findAmounts(text);
  if (!amounts.every(canBeRead)) return true;
  let rest = '';
  let at = 0;
  for (const { start, end } of amounts) {
    rest += `${text.slice(at, start)} ${AMOUNT_MARK} `;
    at = end;
  }
  rest += text.slice(at);
  return FOREIGN_AMOUNT.test(asciiDigits(rest)) || WRITTEN_AMOUNT.test(wordLetters(rest));
}

// ---------- Tokens ----------

const PIECE = new RegExp(`[${LINE_BREAK}][\\s\\u0085]*|[${ARROWS}]|[^\\s\\u0085${ARROWS}]+`, 'g');
const NEWLINE_START = new RegExp(`^[${LINE_BREAK}]`);
const LEADING = new RegExp(`^[${INVISIBLE}${PUNCTUATION}]*`);
const TRAILING = new RegExp(`[${INVISIBLE}${PUNCTUATION}]*$`);
const CLAUSE_END = /[.,;،؛]/;
/** Hidden digits with their separators, such as `••/••/••••`. */
const NUMBERS = /[0-9•](?:[0-9•.,:/\\_٬،٫'’−-]*[0-9•])?/g;

// ---------- Dates, times and references ----------

const LETTER_FORMS: Record<string, string> = {
  'أ': 'ا', 'إ': 'ا', 'آ': 'ا', 'ة': 'ه', 'ى': 'ي', 'ی': 'ي', 'ک': 'ك', 'ە': 'ه', 'ھ': 'ه',
};
/** Like `wordLetters`, but every letter keeps its position. */
const sameLengthLetters = (s: string) =>
  asciiDigits(s).replace(/[A-Zأإآةىیکەھ]/g, (c) => LETTER_FORMS[c] ?? c.toLowerCase());

const DATE_GAP = "[ \\u00A0\\u202F.,،/'’-]{0,4}";
const MONTH_NAME = new RegExp(`(?<!\\p{L})${MONTH}(?: ?/ ?${MONTH})?${NO_LETTER}`, 'gu');
const DAY_BEFORE = new RegExp(`([0-9${MASK}])(st|nd|rd|th|ي)?${DATE_GAP}$`);
const NUMBER_AFTER_MONTH = new RegExp(`^${DATE_GAP}[0-9${MASK}]`);
const HALF_OF_DAY = new RegExp(
  `(?<=[0-9${MASK}]${SPACE}{0,2})(?:am|pm|a\\.m|p\\.m|صباح\\p{M}?ا?\\p{M}?|مساء\\p{M}?|ص|م|پ\\.ن|د\\.ن)(?![\\p{L}0-9${MASK}])`,
  'gu',
);

/** English, Arabic, and the Sorani and Badini names used in Iraq, in the letters of `sameLengthLetters`. */
const WEEKDAY =
  '(?:mon(?:day)?|tue(?:s(?:day)?)?|wed(?:nesday)?|thu(?:rs?(?:day)?)?|fri(?:day)?|sat(?:urday)?|sun(?:day)?' +
  '|(?:ال)?(?:احد|اثنين|ثلاثاء?|اربعاء?|خميس|جمعه|سبت)' +
  '|(?:(?:يهك|ئێك|دوو?|سێ|چوار|چار|پێنج)[ \\u200C]?)?شهم(?:مه|ه|بي|به)|ههيني|ئهيني|جومعه)';
/** Stands for each character of a date. From the private use area, so no ordinary text has it. */
const DATE_MARK = '\uE000';
const DIGIT = `[0-9${MASK}]`;
const NUMERIC_DATE = new RegExp(
  `(?<![0-9${MASK}][-/.:]?)(?:${DIGIT}{1,2}|${DIGIT}{4})([-/.:])${DIGIT}{1,2}(?:\\1(?:${DIGIT}{4}|${DIGIT}{2}))?(?![-/.:]?${DIGIT})`,
  'g',
);
/** The other numbers of a date with a month name: the day or the year after it. */
const REST_OF_DATE = new RegExp(`^(?:${DATE_GAP}${DIGIT}{1,4}(?!${DIGIT})){1,2}`);
const DAY_DIGITS = new RegExp(`${DIGIT}{1,2}$`);
const WEEKDAY_GAP = "[ \\u00A0\\u202F.,،()\\[\\]/-]{0,12}";
const WEEKDAY_NAME = new RegExp(
  `(?<=${DATE_MARK}${WEEKDAY_GAP})(?<!\\p{L})${WEEKDAY}${NO_LETTER}|(?<!\\p{L})${WEEKDAY}${NO_LETTER}(?=${WEEKDAY_GAP}${DATE_MARK})`,
  'gu',
);

const ONLY_WEEKDAY = new RegExp(`^${WEEKDAY}$`, 'u');

/** Whether a token is a weekday that is hidden because it stands beside a date. It can still be a last name. */
export const isHiddenWeekday = (text: string, t: CaptureToken | undefined) =>
  t?.kind === 'number' && ONLY_WEEKDAY.test(sameLengthLetters(text.slice(t.start, t.end)));

/**
 * `wording` is the text at the same length, with the month and weekday of a date hidden like its digits, and without AM
 * or PM. Otherwise the wording would have to be taught again every month and every day of the week. A weekday leaves a
 * `#`, because جمعة and خميس are also last names: علي جمعة must not become علي. In `dates` each character of a date is
 * a DATE_MARK.
 */
function hideDates(text: string, amounts: AmountToken[]): { wording: string; dates: string } {
  const letters = sameLengthLetters(text);
  const isInAmount = (i: number) => amounts.some((a) => i >= a.start && i < a.end);
  const out = text.split('');
  const fill = (from: number, to: number, c: string) => {
    for (let i = from; i < to; i++) out[i] = c;
  };
  const dates = letters.split('');
  /** Marks a date, as far as it does not run into an amount. */
  const markDate = (from: number, to: number) => {
    for (let i = from; i < to && !isInAmount(i); i++) dates[i] = DATE_MARK;
  };
  for (const m of letters.matchAll(MONTH_NAME)) {
    const end = m.index + m[0].length;
    if (isInAmount(m.index)) continue;
    const day = DAY_BEFORE.exec(letters.slice(Math.max(0, m.index - 8), m.index));
    const dayAt = day ? m.index - day[0].length : -1;
    const hasDay = day !== null && !isInAmount(dayAt);
    const after = NUMBER_AFTER_MONTH.exec(letters.slice(end, end + 6));
    if (!hasDay && !(after && !isInAmount(end + after[0].length - 1))) continue;
    fill(m.index, end, MASK);
    if (hasDay && day[2]) fill(dayAt + 1, dayAt + 1 + day[2].length, MASK);
    const dayLength = hasDay ? (DAY_DIGITS.exec(letters.slice(0, dayAt + 1))?.[0].length ?? 0) : 0;
    const rest = REST_OF_DATE.exec(letters.slice(end, end + 20))?.[0].length ?? 0;
    markDate(hasDay ? dayAt + 1 - dayLength : m.index, end + rest);
  }
  for (const m of letters.matchAll(HALF_OF_DAY)) {
    const before = letters.slice(0, m.index).trimEnd().length - 1;
    if (!isInAmount(before) && !isInAmount(m.index)) {
      fill(m.index, m.index + m[0].length, ' ');
      dates.fill(' ', m.index, m.index + m[0].length);
    }
  }
  for (const m of letters.matchAll(NUMERIC_DATE)) markDate(m.index, m.index + m[0].length);
  for (const m of dates.join('').matchAll(WEEKDAY_NAME)) fill(m.index, m.index + m[0].length, MASK);
  return { wording: out.join(''), dates: dates.join('') };
}

/** Numbers with their separators, groups of three after a space, and the groups of four of a card number. */
const HIDDEN_NUMBER = new RegExp(
  `${DIGIT}+(?:(?:[.,٬،٫'’:/_\\u00A0\\u202F-]|(?<=(?<!${DIGIT})${DIGIT}{4}) (?=${DIGIT}{4}(?!${DIGIT}))| (?=${DIGIT}{3}(?!${DIGIT})))${DIGIT}+)*`,
  'g',
);

/** A number outside the amounts: a date or time, or something that may be an amount without a currency. */
export type OtherNumber = { start: number; end: number; digits: number; isBare: boolean; isDate: boolean };

/** Every number of the text that is not in an amount, whether its digits are hidden or not. */
export function otherNumbers(text: string): OtherNumber[] {
  const amounts = findAmounts(text);
  const { dates } = hideDates(text, amounts);
  // One character for each of an amount, so that no number reaches over it.
  const rest = asciiDigits(text).split('');
  for (const { start, end } of amounts) rest.fill(AMOUNT_MARK, start, end);
  return [...rest.join('').matchAll(HIDDEN_NUMBER)].map((m) => {
    const start = m.index;
    const end = start + m[0].length;
    const digits = [...m[0]].filter((c) => /[0-9•]/.test(c)).length;
    const isMarked = [...m[0]].every((c, i) => !/[0-9•]/.test(c) || dates[start + i] === DATE_MARK);
    // `12.50` can be an amount as well as a day and a month, and `5000.00` as well as a year.
    const isDate = isMarked && !new RegExp(`^${DIGIT}+[.]${DIGIT}+$`).test(m[0]);
    return { start, end, digits, isBare: digits === m[0].length, isDate };
  });
}

const NUMBER_WORDS = new RegExp(`^(?:[وفبل]{0,2}(?:ال)?${NUMBER_WORD}-?){1,3}$`, 'u');
/** Whether a token is a number in words, as `twenty-five`. */
export const isNumberWord = (t: CaptureToken) => t.kind === 'word' && NUMBER_WORDS.test(wordLetters(t.norm));

/** Short words that can stand between hidden numbers and say something. */
const SHORT_WORDS = new Set([
  'to', 'at', 'in', 'out', 'by', 'of', 'for', 'via', 'me', 'my', 'cr', 'dr', 'db', 'dt', 'ct', 'dep', 'rec', 'up', 'no', 'not', 'ok', 'fee', 'due', 'pay', 'iqd', 'usd',
]);
const LETTER_RUN = /[a-z]+/g;
const NUMBER_RUNS = /#(?:[-./\\_:]{0,3}#)+/g;

/** Anything else in the word, such as an arrow, can show the direction: `fib#→nbi#`. */
const PLAIN_REFERENCE = /^[a-z#._:/\\-]+$/;

/** `a#f#k#`, a random reference, as `#`. Longer words stay, and so do other scripts: they can show the direction. */
function hideReference(norm: string): string {
  if (norm.split('#').length < 3 || !PLAIN_REFERENCE.test(norm)) return norm;
  return norm.replace(LETTER_RUN, (w) => (w.length > 3 || SHORT_WORDS.has(w) ? w : '#')).replace(NUMBER_RUNS, '#');
}

/** A word as the shape shows it. Marks and letter forms stay: إليّ is "to me", إلى is "to". */
const shapeWord = (word: string) => hideReference(asciiDigits(word.replace(INVISIBLES, '')).toLowerCase().replace(NUMBERS, '#'));

/** The words, numbers, amounts and line breaks of a text. Pure punctuation gives no token. */
export function captureTokens(text: string): CaptureToken[] {
  const tokens: CaptureToken[] = [];
  const amounts = readAmounts(text);
  const { wording } = hideDates(text, amounts);
  const endClause = (punctuation: string) => {
    const last = tokens.at(-1);
    if (last && last.kind !== 'newline' && CLAUSE_END.test(punctuation)) last.endsClause = true;
  };
  const addPieces = (from: number, to: number) => {
    for (const m of wording.slice(from, to).matchAll(PIECE)) {
      const at = from + m.index;
      if (NEWLINE_START.test(m[0])) {
        const isBlankLine = tokens.at(-1)?.kind === 'newline';
        if (!isBlankLine) tokens.push({ kind: 'newline', norm: '⏎', start: at, end: at + m[0].length, endsClause: false });
        continue;
      }
      const leading = LEADING.exec(m[0])![0];
      endClause(leading);
      const rest = m[0].slice(leading.length);
      const trailing = TRAILING.exec(rest)![0];
      const word = rest.slice(0, rest.length - trailing.length);
      const norm = shapeWord(word);
      if (norm === '') continue;
      const start = at + leading.length;
      tokens.push({ kind: norm === '#' ? 'number' : 'word', norm, start, end: start + word.length, endsClause: false });
      endClause(trailing);
    }
  };

  let at = 0;
  amounts.forEach((a, amountIndex) => {
    addPieces(at, a.start);
    tokens.push({ kind: 'amount', norm: a.norm, start: a.start, end: a.end, amountIndex, endsClause: text[a.end - 1] === '.' });
    at = a.end;
  });
  addPieces(at, text.length);
  return tokens;
}

// ---------- Names ----------

/** Whether a token is a guillemet, which is never part of a name. */
export const isArrow = (t: CaptureToken | undefined) => t !== undefined && ARROWS.includes(t.norm);

/** The range without the guillemets around it, which the owner may have picked with the name. */
function insideArrows(tokens: CaptureToken[], r: NameRange): NameRange {
  let { from, to } = r;
  while (from < to && isArrow(tokens[from])) from++;
  while (to > from && isArrow(tokens[to])) to--;
  return { from, to };
}

/** The name as written, without outer punctuation. */
export function nameText(text: string, tokens: CaptureToken[], r: NameRange): string {
  const { from, to } = insideArrows(tokens, r);
  return text.slice(tokens[from].start, tokens[to].end);
}

const AROUND_NAME = `[\\s${INVISIBLE}${PUNCTUATION}${ARROWS}]*`;
const BEFORE_KEY = new RegExp(`^${AROUND_NAME}`);
const AFTER_KEY = new RegExp(`${AROUND_NAME}$`);

/** One key for the spellings of a name. Hidden digits stay `•`, so `Cafe ••` is not the payee `Cafe 11`. */
export function nameKey(name: string): string {
  return normaliseText(name.replace(INVISIBLES, '')).replace(BEFORE_KEY, '').replace(AFTER_KEY, '');
}

// ---------- Shapes ----------

const NAME = '{name}';
const MAX_NAME_WORDS = 6;

/** The wording of a message without its amounts, numbers and name. */
export function shapeOf(tokens: CaptureToken[], name: NameRange | null): string {
  const norms = tokens.map((t) => t.norm);
  if (name) {
    const { from, to } = insideArrows(tokens, name);
    norms.splice(from, to - from + 1, NAME);
  }
  return norms.join(' ');
}

const HAS_LETTER = /\p{L}/u;
const HAS_LETTER_OR_NUMBER = /[\p{L}#]/u;

/** A symbol at the edge of a name, or an arrow anywhere, is part of the wording: `❌ Hiwa` is not a shop. */
export function canBeName(words: CaptureToken[]): boolean {
  return (
    words.length >= 1 &&
    words.length <= MAX_NAME_WORDS &&
    words.every((t) => (t.kind === 'word' || t.kind === 'number') && !isArrow(t)) &&
    words.some((t) => HAS_LETTER.test(t.norm)) &&
    HAS_LETTER_OR_NUMBER.test(words[0].norm) &&
    HAS_LETTER_OR_NUMBER.test(words[words.length - 1].norm)
  );
}

/** The name found where the shape has one; null when any other word differs. */
export function matchShape(shape: string, tokens: CaptureToken[]): { name: NameRange | null } | null {
  const parts = shape.split(' ');
  const at = parts.indexOf(NAME);
  if (at < 0) return shape === shapeOf(tokens, null) ? { name: null } : null;
  const name: NameRange = { from: at, to: tokens.length - (parts.length - at) };
  if (!canBeName(tokens.slice(name.from, name.to + 1))) return null;
  return shapeOf(tokens, name) === shape ? { name } : null;
}
