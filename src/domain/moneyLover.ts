/**
 * Tolerant Money Lover CSV parser (spec Rulings 22–29). The export format is not documented
 * officially, so delimiter, header names, date order and number format are all detected.
 * Bad rows are collected with a reason, never fatal; only a file without Date or Amount is refused.
 */
import { detectSeparator, parseCsv, type CsvRecord } from './csv';
import { CURRENCIES, type CurrencyCode } from './currency';
import { normaliseText } from './search';
import type { TextEncodingName } from './textDecode';
import { uuidv5 } from './uuid5';

export const IMPORT_NAMESPACE = '9b2f7c4e-1d3a-4e8b-a6f0-5c7d2e9b1a43';

export type MlRow = {
  line: number;
  wallet: string;
  date: string;
  amount: number;
  currency: CurrencyCode;
  category: string;
  note: string;
  payee: string;
  transfer: 'out' | 'in' | null;
  key: string;
};
export type MlBadRow = { line: number; reason: string };
export type MlWallet = { name: string; currency: CurrencyCode; rows: number; net: number };
/** Transfer candidates are left out. */
export type MlCategory = { name: string; rows: number; incomeOnly: boolean };
export type MlFile = {
  /** How the bytes were read (from `decodeBytes`), so the preview can say "Read as Arabic (Windows) text". */
  encoding: TextEncodingName;
  separator: ',' | ';' | '\t';
  dateOrder: 'dmy' | 'mdy';
  rows: MlRow[];
  bad: MlBadRow[];
  wallets: MlWallet[];
  categories: MlCategory[];
  firstDate: string | null;
  lastDate: string | null;
  digest: string;
};

export class MlFormatError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'MlFormatError';
  }
}

const NO_COLUMNS = "This doesn't look like a Money Lover export: it has no Date or Amount column.";
const DEFAULT_WALLET = 'Money Lover';
const DEFAULT_CURRENCY: CurrencyCode = 'IQD';

// ---------- Text helpers ----------

/** NFC where the engine has it, so decomposed Vietnamese matches the alias tables. */
const nfc = (s: string) => (typeof s.normalize === 'function' ? s.normalize('NFC') : s);
const norm = (s: string) => normaliseText(nfc(s));

/** Arabic-Indic and extended Arabic-Indic digits → ASCII; Arabic decimal/thousands marks → `.`/`,`. */
function asciiDigits(s: string): string {
  let out = '';
  for (const ch of s) {
    const c = ch.codePointAt(0)!;
    if (c >= 0x0660 && c <= 0x0669) out += String(c - 0x0660);
    else if (c >= 0x06f0 && c <= 0x06f9) out += String(c - 0x06f0);
    else if (c === 0x066b) out += '.';
    else if (c === 0x066c) out += ',';
    else out += ch;
  }
  return out;
}

// ---------- Header mapping (Ruling 24) ----------

type Column = 'date' | 'amount' | 'category' | 'wallet' | 'currency' | 'note' | 'payee';

const ALIASES: Record<Column, string[]> = {
  date: ['date', 'ngày', 'التاريخ'],
  amount: ['amount', 'số tiền', 'المبلغ'],
  category: ['category', 'danh mục', 'الفئة'],
  wallet: ['wallet', 'account', 'ví', 'المحفظة'],
  currency: ['currency', 'tiền tệ', 'العملة'],
  note: ['note', 'notes', 'memo', 'description', 'ghi chú', 'ملاحظة'],
  payee: ['with', 'display name', 'payee', 'merchant', 'với'],
};
// Ignored headers (`id`, `no`, `#`, `event`, `exclude report`) simply match no column.
const HEADER_LOOKUP = new Map<string, Column>();
for (const col of Object.keys(ALIASES) as Column[]) for (const a of ALIASES[col]) HEADER_LOOKUP.set(norm(a), col);

function mapHeader(fields: string[]): Partial<Record<Column, number>> {
  const map: Partial<Record<Column, number>> = {};
  fields.forEach((h, i) => {
    const col = HEADER_LOOKUP.get(norm(h.replace(/^\uFEFF/, '')));
    if (col && map[col] === undefined) map[col] = i;
  });
  return map;
}

// ---------- Dates (Ruling 25) ----------

type DateOrder = 'dmy' | 'mdy';

const NUMERIC_DATE = /^(\d{1,2})([/.-])(\d{1,2})\2(\d{4}|\d{2})(?:[ T].*)?$/;
const ISO_DATE = /^(\d{4})([/.-])(\d{1,2})\2(\d{1,2})(?:[ T].*)?$/;
const NAMED_DATE = /^(\d{1,2})[ -]([a-z]{3,})\.?,?[ -](\d{4})(?:[ ,T].*)?$/i;
const MONTHS = ['january', 'february', 'march', 'april', 'may', 'june', 'july', 'august', 'september', 'october', 'november', 'december'];
/** `Dec`, `December` and `Sept` → 1-based month; 0 when not an English month name. */
const monthNumber = (word: string) => {
  const w = word.toLowerCase();
  return MONTHS.findIndex((name) => name === w || name.slice(0, 3) === w || (w === 'sept' && name === 'september')) + 1;
};

function isoDate(y: number, m: number, d: number): string | null {
  if (m < 1 || m > 12 || d < 1) return null;
  const days = new Date(Date.UTC(y, m, 0)).getUTCDate();
  if (d > days) return null;
  return `${String(y).padStart(4, '0')}-${String(m).padStart(2, '0')}-${String(d).padStart(2, '0')}`;
}

/** The two leading numbers of a numeric `a/b/yyyy` date, or null. */
function numericParts(raw: string): [number, number] | null {
  const m = NUMERIC_DATE.exec(asciiDigits(raw.trim()));
  return m ? [Number(m[1]), Number(m[3])] : null;
}

/** `YYYY-MM-DD`, or null when unreadable or impossible. */
function parseMlDate(raw: string, order: DateOrder): string | null {
  const t = asciiDigits(raw.trim());
  let m = NUMERIC_DATE.exec(t);
  if (m) {
    const a = Number(m[1]);
    const b = Number(m[3]);
    const y = m[4].length === 2 ? 2000 + Number(m[4]) : Number(m[4]);
    return order === 'dmy' ? isoDate(y, b, a) : isoDate(y, a, b);
  }
  m = ISO_DATE.exec(t);
  if (m) return isoDate(Number(m[1]), Number(m[3]), Number(m[4]));
  m = NAMED_DATE.exec(t);
  if (m) {
    const month = monthNumber(m[2]);
    return month ? isoDate(Number(m[3]), month, Number(m[1])) : null;
  }
  return null;
}

/** Decided once per file: a first part > 12 means day-first, a second part > 12 month-first; with both, the order that parses more wins; else day-first. */
function decideDateOrder(raws: string[]): DateOrder {
  let firstBig = false;
  let secondBig = false;
  for (const r of raws) {
    const p = numericParts(r);
    if (!p) continue;
    if (p[0] > 12) firstBig = true;
    if (p[1] > 12) secondBig = true;
  }
  if (firstBig && secondBig) {
    const count = (o: DateOrder) => raws.filter((r) => numericParts(r) && parseMlDate(r, o)).length;
    return count('mdy') > count('dmy') ? 'mdy' : 'dmy';
  }
  return secondBig ? 'mdy' : 'dmy';
}

// ---------- Amounts (Ruling 26) ----------

const STRIP_SYMBOLS = /د\.ع|د\.إ|[$€£₺]/g;
const STRIP_CODES = new RegExp(Object.keys(CURRENCIES).join('|'), 'gi');
const SPACES = /[\s\u00a0\u2007\u2009\u202f]/g;

/**
 * A signed amount in minor units of `currency`. `'decimals'` when it has more (non-zero) fraction
 * digits than the currency allows; `'unreadable'` when it is not a number.
 */
export function parseMlAmount(text: string, currency: CurrencyCode): number | 'unreadable' | 'decimals' {
  let t = asciiDigits(text).replace(STRIP_SYMBOLS, '').replace(STRIP_CODES, '').replace(SPACES, '');
  let negative = false;
  const sign = /^[-+\u2212]/.exec(t);
  if (sign) {
    negative = sign[0] !== '+';
    t = t.slice(1);
  }
  const paren = /^\((.*)\)$/.exec(t);
  if (paren) {
    negative = true;
    t = paren[1];
  }
  if (!/^[\d.,]*\d[\d.,]*$/.test(t)) return 'unreadable';

  const lastDot = t.lastIndexOf('.');
  const lastComma = t.lastIndexOf(',');
  let decimalMark: '.' | ',' | null = null;
  if (lastDot >= 0 && lastComma >= 0) decimalMark = lastDot > lastComma ? '.' : ',';
  else if (lastDot >= 0 || lastComma >= 0) {
    const mark = lastDot >= 0 ? '.' : ',';
    const occurrences = t.split(mark).length - 1;
    const after = t.length - t.lastIndexOf(mark) - 1;
    decimalMark = occurrences > 1 || after === 3 ? null : mark;
  }
  let whole = t;
  let frac = '';
  if (decimalMark) {
    const at = t.lastIndexOf(decimalMark);
    whole = t.slice(0, at);
    frac = t.slice(at + 1);
    if (frac.includes(decimalMark === '.' ? ',' : '.') || whole.includes(decimalMark)) return 'unreadable';
  }
  whole = whole.replace(/[.,]/g, '');
  // Trailing zeros carry no value: `25000.00` is a whole IQD amount.
  frac = frac.replace(/0+$/, '');
  const decimals = CURRENCIES[currency].decimals;
  if (frac.length > decimals) return 'decimals';
  const minor = Number((whole || '0') + frac.padEnd(decimals, '0'));
  if (!Number.isSafeInteger(minor)) return 'unreadable';
  return negative && minor !== 0 ? -minor : minor;
}

// ---------- Transfers (Ruling 28) ----------

const TRANSFER_CATEGORIES = new Set(
  ['outgoing transfer', 'incoming transfer', 'transfer', 'chuyển tiền đi', 'chuyển tiền đến', 'تحويل'].map(norm),
);

/**
 * Greedy in file order: each outgoing candidate pairs with the first unpaired incoming candidate on
 * the same date, with the same absolute amount, in a different wallet of the same currency.
 */
export function pairTransfers(rows: MlRow[]): { pairs: { out: MlRow; in: MlRow }[]; unpaired: MlRow[] } {
  const candidates = rows.filter((r) => r.transfer !== null);
  const paired = new Set<MlRow>();
  const pairs: { out: MlRow; in: MlRow }[] = [];
  for (const out of candidates) {
    if (out.transfer !== 'out') continue;
    const into = candidates.find(
      (r) =>
        r.transfer === 'in' &&
        !paired.has(r) &&
        r.date === out.date &&
        r.amount === -out.amount &&
        r.wallet !== out.wallet &&
        r.currency === out.currency,
    );
    if (!into) continue;
    paired.add(out);
    paired.add(into);
    pairs.push({ out, in: into });
  }
  return { pairs, unpaired: candidates.filter((r) => !paired.has(r)) };
}

// ---------- The file ----------

type Draft = {
  line: number;
  wallet: string;
  date: string;
  rawAmount: string;
  /** null when the cell was empty: the row takes its wallet's currency. */
  currency: CurrencyCode | null;
  category: string;
  note: string;
  payee: string;
  amount?: number;
};

/** `encoding` is what `decodeBytes` reported for the file; it is passed through to the result. */
export function parseMoneyLover(text: string, encoding: TextEncodingName = 'utf-8'): MlFile {
  const { sep, skipFirstLine } = detectSeparator(text);
  const records = parseCsv(text, sep, skipFirstLine).filter((r) => r.fields.some((f) => f.trim() !== ''));
  if (records.length === 0) throw new MlFormatError(NO_COLUMNS);
  const cols = mapHeader(records[0].fields);
  if (cols.date === undefined || cols.amount === undefined) throw new MlFormatError(NO_COLUMNS);
  const headerCount = records[0].fields.length;
  const data = records.slice(1);
  const cell = (fields: string[], col: Column) => {
    const i = cols[col];
    return i === undefined ? '' : (fields[i] ?? '').trim();
  };

  // A record that broke the CSV structure is a bad row, and its cells are not trusted for anything.
  const structural = (r: CsvRecord): string | null => {
    if (r.unclosedQuote) return 'unclosed quote';
    // Extra non-empty fields mean the columns shifted (e.g. an unquoted `-1,000` in a comma file).
    // Trailing empty fields (Excel's `;;;`) are fine.
    let used = r.fields.length;
    while (used > headerCount && r.fields[used - 1].trim() === '') used--;
    return used > headerCount ? `more columns than the header (${used} vs ${headerCount})` : null;
  };
  const dateOrder = decideDateOrder(data.filter((r) => !structural(r)).map((r) => cell(r.fields, 'date')));
  const bad: MlBadRow[] = [];

  // Pass 1: dates and currency codes; amounts for rows that name their currency.
  const drafts: Draft[] = [];
  for (const record of data) {
    const { line, fields } = record;
    const problem = structural(record);
    if (problem) {
      bad.push({ line, reason: problem });
      continue;
    }
    const rawDate = cell(fields, 'date');
    const date = parseMlDate(rawDate, dateOrder);
    if (!date) {
      bad.push({ line, reason: `unreadable date "${rawDate}"` });
      continue;
    }
    let currency: CurrencyCode | null = null;
    if (cols.currency === undefined) currency = DEFAULT_CURRENCY;
    else {
      const rawCur = cell(fields, 'currency');
      if (rawCur !== '') {
        const code = rawCur.toUpperCase();
        if (!(code in CURRENCIES)) {
          bad.push({ line, reason: `unknown currency "${rawCur}"` });
          continue;
        }
        currency = code as CurrencyCode;
      }
    }
    const draft: Draft = {
      line,
      wallet: cell(fields, 'wallet') || DEFAULT_WALLET,
      date,
      rawAmount: cell(fields, 'amount'),
      currency,
      category: cell(fields, 'category'),
      note: cell(fields, 'note'),
      payee: cell(fields, 'payee'),
    };
    if (currency) {
      const amount = parseMlAmount(draft.rawAmount, currency);
      if (typeof amount !== 'number') {
        bad.push({ line, reason: amountReason(amount, currency, draft.rawAmount) });
        continue;
      }
      draft.amount = amount;
    }
    drafts.push(draft);
  }

  // Wallet currency: the most common among its rows whose date and amount parsed; ties → earliest row.
  const votes = new Map<string, Map<CurrencyCode, number>>();
  for (const d of drafts) {
    if (!d.currency) continue;
    const w = votes.get(d.wallet) ?? new Map<CurrencyCode, number>();
    w.set(d.currency, (w.get(d.currency) ?? 0) + 1); // Map keeps first-seen order, so ties go to the earliest
    votes.set(d.wallet, w);
  }
  const walletCurrency = (wallet: string): CurrencyCode => {
    let best: CurrencyCode = DEFAULT_CURRENCY;
    let n = 0;
    for (const [c, k] of votes.get(wallet) ?? []) if (k > n) [best, n] = [c, k];
    return best;
  };

  // Pass 2: currency agreement, blank-currency amounts, zero amounts, keys.
  const rows: MlRow[] = [];
  const seen = new Map<string, number>();
  for (const d of drafts) {
    const wc = walletCurrency(d.wallet);
    const currency = d.currency ?? wc;
    if (currency !== wc) {
      bad.push({ line: d.line, reason: `currency ${currency} differs from wallet "${d.wallet}" (${wc})` });
      continue;
    }
    const amount = d.amount ?? parseMlAmount(d.rawAmount, currency);
    if (typeof amount !== 'number') {
      bad.push({ line: d.line, reason: amountReason(amount, currency, d.rawAmount) });
      continue;
    }
    if (amount === 0) {
      bad.push({ line: d.line, reason: 'zero amount' });
      continue;
    }
    const tuple = [d.wallet, d.date, amount, currency, d.category, d.note, d.payee].join('|');
    const n = seen.get(tuple) ?? 0;
    seen.set(tuple, n + 1);
    rows.push({
      line: d.line,
      wallet: d.wallet,
      date: d.date,
      amount,
      currency,
      category: d.category,
      note: d.note,
      payee: d.payee,
      transfer: TRANSFER_CATEGORIES.has(norm(d.category)) ? (amount < 0 ? 'out' : 'in') : null,
      key: `${tuple}|#${n}`,
    });
  }
  bad.sort((a, b) => a.line - b.line);

  const wallets = new Map<string, MlWallet>();
  const categories = new Map<string, MlCategory>();
  let firstDate: string | null = null;
  let lastDate: string | null = null;
  for (const r of rows) {
    const w = wallets.get(r.wallet) ?? { name: r.wallet, currency: r.currency, rows: 0, net: 0 };
    w.rows++;
    w.net += r.amount;
    wallets.set(r.wallet, w);
    if (r.transfer === null && r.category !== '') {
      const c = categories.get(r.category) ?? { name: r.category, rows: 0, incomeOnly: true };
      c.rows++;
      c.incomeOnly = c.incomeOnly && r.amount > 0;
      categories.set(r.category, c);
    }
    if (firstDate === null || r.date < firstDate) firstDate = r.date;
    if (lastDate === null || r.date > lastDate) lastDate = r.date;
  }

  return {
    encoding,
    separator: sep,
    dateOrder,
    rows,
    bad,
    wallets: [...wallets.values()],
    categories: [...categories.values()],
    firstDate,
    lastDate,
    digest: uuidv5(text, IMPORT_NAMESPACE),
  };
}

function amountReason(result: 'unreadable' | 'decimals', currency: CurrencyCode, raw: string): string {
  return result === 'decimals' ? `too many decimals for ${currency} "${raw}"` : `unreadable amount "${raw}"`;
}
