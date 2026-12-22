import { CURRENCIES } from '../currency';
import { normaliseText } from '../search';
import type { AmountOption, AmountToken, CaptureCurrency, CaptureToken, NameRange, Reading } from './types';

// Reads texts that CaptureGate.kt has filtered: digits outside the money amounts are `•`. The currency markers, the
// distances to them and the number forms are the gate's, so change both together.

// ---------- Characters ----------

const MASK = '•';
/** Zero-width characters, and letters and symbols that look like a space. */
const INVISIBLE = '\\u00AD\\u200B-\\u200F\\u2060-\\u2064\\uFEFF\\u2800\\u115F\\u1160\\u3164\\uFFA0';
const INVISIBLES = new RegExp(`[${INVISIBLE}]`, 'g');
/** Ordinary punctuation. Signs, symbols and emoji are not in it: they can show the direction or a failure. */
const PUNCTUATION = '.,;:!?…،؛؟٬٫"\'`‘’‚“”„«»‹›()\\[\\]{}';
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

/** What may stand between two things that are right beside each other. A shape does not show any of it. */
const GAP = `[\\s\\u0085${INVISIBLE}${PUNCTUATION}]*`;
const NUMBER_BEFORE = new RegExp(`[0-9${MASK}]${GAP}$`);
const NUMBER_AFTER = new RegExp(`^${GAP}[0-9${MASK}]`);
const SIGNED_GAP = `[\\s\\u0085${INVISIBLE}${PUNCTUATION}+−\\u2010-\\u2015-]*`;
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
const ENDS_WITH_MONTH = new RegExp(`(?<!\\p{L})(?:${MONTHS})[\\s./'‘’,،+−-]*$`, 'u');
const JOINED_TO_DATE = /[/.'‘’]$/;

/** `••/Dec/26 500 IQD` is 500, not 26,500: the first group of a number split by spaces can belong to a date. */
function followsDate(before: string): boolean {
  if (JOINED_TO_DATE.test(before)) return true;
  // The longest month name is far shorter.
  const letters = normaliseText(before.slice(-40).replace(INVISIBLES, '')).replace(/[ەھ]/g, 'ه');
  return ENDS_WITH_MONTH.test(letters);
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

  let hiddenAmount = false;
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
      const alwaysAsk = SPACE_GROUPED.test(n.number) && followsDate(ascii.slice(0, n.start));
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

// ---------- Tokens ----------

const PIECE = new RegExp(`[${LINE_BREAK}][\\s\\u0085]*|[^\\s\\u0085]+`, 'g');
const NEWLINE_START = new RegExp(`^[${LINE_BREAK}]`);
const LEADING = new RegExp(`^[${INVISIBLE}${PUNCTUATION}]*`);
const TRAILING = new RegExp(`[${INVISIBLE}${PUNCTUATION}]*$`);
const CLAUSE_END = /[.,;،؛]/;
/** Hidden digits with their separators, such as `••/••/••••`. */
const NUMBERS = /[0-9•](?:[0-9•.,:/\\_٬،٫'’−-]*[0-9•])?/g;

/** The words, numbers, amounts and line breaks of a text. Pure punctuation gives no token. */
export function captureTokens(text: string): CaptureToken[] {
  const tokens: CaptureToken[] = [];
  const endClause = (punctuation: string) => {
    const last = tokens.at(-1);
    if (last && last.kind !== 'newline' && CLAUSE_END.test(punctuation)) last.endsClause = true;
  };
  const addPieces = (from: number, to: number) => {
    for (const m of text.slice(from, to).matchAll(PIECE)) {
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
      const norm = normaliseText(word.replace(INVISIBLES, '')).replace(NUMBERS, '#');
      if (norm === '') continue;
      const start = at + leading.length;
      tokens.push({ kind: norm === '#' ? 'number' : 'word', norm, start, end: start + word.length, endsClause: false });
      endClause(trailing);
    }
  };

  let at = 0;
  readAmounts(text).forEach((a, amountIndex) => {
    addPieces(at, a.start);
    tokens.push({ kind: 'amount', norm: a.norm, start: a.start, end: a.end, amountIndex, endsClause: text[a.end - 1] === '.' });
    at = a.end;
  });
  addPieces(at, text.length);
  return tokens;
}

// ---------- Names ----------

/** The name as written, without outer punctuation. */
export function nameText(text: string, tokens: CaptureToken[], r: NameRange): string {
  return text.slice(tokens[r.from].start, tokens[r.to].end);
}

/** One key for the spellings of a name. Hidden digits stay `•`, so `Cafe ••` is not the payee `Cafe 11`. */
export function nameKey(name: string): string {
  return normaliseText(name.replace(INVISIBLES, '')).replace(LEADING, '').replace(TRAILING, '');
}

// ---------- Shapes ----------

const NAME = '{name}';
const MAX_NAME_WORDS = 6;

/** The wording of a message without its amounts, numbers and name. */
export function shapeOf(tokens: CaptureToken[], name: NameRange | null): string {
  const norms = tokens.map((t) => t.norm);
  if (name) norms.splice(name.from, name.to - name.from + 1, NAME);
  return norms.join(' ');
}

const HAS_LETTER = /\p{L}/u;
const HAS_LETTER_OR_NUMBER = /[\p{L}#]/u;

/** A symbol at the edge of a name is part of the wording: `❌ Hiwa` is not a shop. */
function canBeName(words: CaptureToken[]): boolean {
  return (
    words.length >= 1 &&
    words.length <= MAX_NAME_WORDS &&
    words.every((t) => t.kind === 'word' || t.kind === 'number') &&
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
