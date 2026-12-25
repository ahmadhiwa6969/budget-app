import { type CurrencyCode, CURRENCIES } from './currency';
import { RECEIPT_LIMIT } from './receipts';
import { assertRule } from './schedule';
import type { ScheduleRule } from './types';

// The one unfinished payment that the phone keeps. It is private: never synced, exported or logged. Whatever is stored is checked in
// every field, for a wrong value would become a wrong payment, or stop the app.

/** Raise it when the shape below changes: a draft of another version is deleted, never guessed at. */
const VERSION = 1;
export const DRAFT_KEPT_MS = 24 * 3_600_000;

export type DraftMode = 'expense' | 'income' | 'transfer' | 'loan';
export type DraftLoanKind = 'lent' | 'repaid' | 'borrowed' | 'paidBack';
type Ends = { kind: 'never' } | { kind: 'date'; date: string } | { kind: 'count'; count: number };
export type DraftRepeat = { rule: ScheduleRule | null; ends: Ends; remind: boolean | null };

/** A photo that was made small already. `file` is its name in the resizer's folder. */
export type DraftPhoto = { id: string; file: string; width: number; height: number };

export type EntryDraft = {
  kind: 'entry';
  accountId: string | null;
  payee: string;
  /** Of the payee that had this name. */
  payeeId: string | null;
  categoryId: string | null;
  explicit: boolean;
  rateText: string | null;
  splits: { categoryId: string | null; text: string; note: string | null }[] | null;
  favourite: { wanted: boolean; name: string | null; remember: boolean };
};
export type TransferDraft = {
  kind: 'transfer';
  fromId: string | null;
  toId: string | null;
  fee: string;
  received: string;
  categoryId: string | null;
  asShortcut: boolean;
};
export type LoanDraft = {
  kind: 'loan';
  loan: DraftLoanKind;
  owesMe: string | null;
  iOwe: string | null;
  accountId: string | null;
  categoryId: string | null;
  received: string;
  rateText: string | null;
};
export type DraftForm = EntryDraft | TransferDraft | LoanDraft;

/** What the screen around the forms holds. */
export type DraftCommon = {
  mode: DraftMode;
  /** Exactly as typed, in `currency`. */
  digits: string;
  currency: CurrencyCode;
  /** Set when a favourite filled the amount in, or its account is gone: with another currency the amount goes. */
  filledIn: CurrencyCode | null;
  /** The currency that is shown while no account is chosen. */
  emptyCurrency: CurrencyCode | null;
  name: string;
  date: string;
  time: string | null;
  repeat: DraftRepeat;
};

export type PaymentDraft = DraftCommon & {
  id: string;
  budgetId: string;
  /** Epoch milliseconds. */
  savedAt: number;
  form: DraftForm;
  /** The currency that each account in `form` had. */
  currencies: Record<string, CurrencyCode>;
  photos: DraftPhoto[];
  /** The camera or the picker is open for this payment, so a picture that Android delivers later is its own. */
  isPicking: boolean;
  /** False when it is there only for the picture that is being taken. */
  isTyped: boolean;
};

export const isDraftEmpty = (d: PaymentDraft): boolean => !d.isTyped && d.photos.length === 0;

export const draftText = (d: PaymentDraft): string => JSON.stringify({ v: VERSION, ...d });

/** False too for a time that is a day ahead: the clock was wrong, and otherwise the draft might stay for years. */
export const isDraftFresh = (d: PaymentDraft, now: number): boolean => Math.abs(now - d.savedAt) < DRAFT_KEPT_MS;

// ---------- Reading ----------

class Unreadable extends Error {}
const check = (isRight: boolean) => {
  if (!isRight) throw new Unreadable();
};
type Raw = Record<string, unknown>;
const object = (v: unknown): Raw => (check(typeof v === 'object' && v !== null && !Array.isArray(v)), v as Raw);
const text = (v: unknown): string => (check(typeof v === 'string'), v as string);
const flag = (v: unknown): boolean => (check(typeof v === 'boolean'), v as boolean);
const count = (v: unknown): number => (check(typeof v === 'number' && Number.isSafeInteger(v) && v > 0), v as number);
const list = (v: unknown): unknown[] => (check(Array.isArray(v)), v as unknown[]);
const orNull = <T>(read: (v: unknown) => T) => (v: unknown): T | null => (v === null ? null : read(v));
const oneOf = <T extends string>(...values: T[]) => (v: unknown): T => (check(values.includes(v as T)), v as T);
const matching = (re: RegExp) => (v: unknown): string => (check(re.test(text(v))), v as string);

const currency = oneOf(...(Object.keys(CURRENCIES) as CurrencyCode[]));
const digits = matching(/^(\d{0,16}(\.\d{0,3})?)?$/);
const date = (v: unknown): string => {
  const s = matching(/^\d{4}-\d{2}-\d{2}$/)(v);
  const at = new Date(`${s}T00:00:00Z`);
  check(!Number.isNaN(at.getTime()) && at.toISOString().startsWith(s)); // not 30 February
  return s;
};
const time = matching(/^([01]\d|2[0-3]):[0-5]\d$/);
const id = orNull(text);

function repeat(v: unknown): DraftRepeat {
  const r = object(v);
  const rule = orNull((x) => {
    const { freq, every } = object(x);
    const made = { freq, every } as ScheduleRule;
    assertRule(made);
    return made;
  })(r.rule);
  const e = object(r.ends);
  const kind = oneOf('never', 'date', 'count')(e.kind);
  const ends: Ends = kind === 'date' ? { kind, date: date(e.date) } : kind === 'count' ? { kind, count: count(e.count) } : { kind };
  return { rule, ends, remind: orNull(flag)(r.remind) };
}

function form(v: unknown): DraftForm {
  const f = object(v);
  switch (f.kind) {
    case 'entry': {
      const favourite = object(f.favourite);
      return {
        kind: 'entry',
        accountId: id(f.accountId),
        payee: text(f.payee),
        payeeId: id(f.payeeId),
        categoryId: id(f.categoryId),
        explicit: flag(f.explicit),
        rateText: orNull(text)(f.rateText),
        splits: orNull((x) =>
          list(x).map((p) => {
            const { categoryId, text: amount, note } = object(p);
            return { categoryId: id(categoryId), text: digits(amount), note: orNull(text)(note) };
          }),
        )(f.splits),
        favourite: { wanted: flag(favourite.wanted), name: orNull(text)(favourite.name), remember: flag(favourite.remember) },
      };
    }
    case 'transfer':
      return {
        kind: 'transfer',
        fromId: id(f.fromId),
        toId: id(f.toId),
        fee: digits(f.fee),
        received: digits(f.received),
        categoryId: id(f.categoryId),
        asShortcut: flag(f.asShortcut),
      };
    case 'loan':
      return {
        kind: 'loan',
        loan: oneOf<DraftLoanKind>('lent', 'repaid', 'borrowed', 'paidBack')(f.loan),
        owesMe: id(f.owesMe),
        iOwe: id(f.iOwe),
        accountId: id(f.accountId),
        categoryId: id(f.categoryId),
        received: digits(f.received),
        rateText: orNull(text)(f.rateText),
      };
    default:
      throw new Unreadable();
  }
}

const FORM_OF: Record<DraftMode, DraftForm['kind']> = { expense: 'entry', income: 'entry', transfer: 'transfer', loan: 'loan' };

/** Null for anything that isn't whole or is of another version. Never throws. */
export function parseDraft(stored: string): PaymentDraft | null {
  try {
    const d = object(JSON.parse(stored));
    check(d.v === VERSION);
    const mode = oneOf<DraftMode>('expense', 'income', 'transfer', 'loan')(d.mode);
    const read: PaymentDraft = {
      id: text(d.id),
      budgetId: text(d.budgetId),
      savedAt: count(d.savedAt),
      mode,
      digits: digits(d.digits),
      currency: currency(d.currency),
      filledIn: orNull(currency)(d.filledIn),
      emptyCurrency: orNull(currency)(d.emptyCurrency),
      name: text(d.name),
      date: date(d.date),
      time: orNull(time)(d.time),
      repeat: repeat(d.repeat),
      form: form(d.form),
      currencies: Object.fromEntries(Object.entries(object(d.currencies)).map(([k, v]) => [k, currency(v)])),
      photos: list(d.photos).map((x) => {
        const p = object(x);
        // Only a name: it is looked for, and deleted, in one folder.
        return { id: text(p.id), file: matching(/^[\w-][\w.-]*$/)(p.file), width: count(p.width), height: count(p.height) };
      }),
      isPicking: flag(d.isPicking),
      isTyped: flag(d.isTyped),
    };
    check(FORM_OF[mode] === read.form.kind && read.photos.length <= RECEIPT_LIMIT);
    return read;
  } catch {
    return null;
  }
}
