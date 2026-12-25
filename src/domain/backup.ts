/**
 * Reads a file made by `exportJson` (restore spec, Rulings 3, 5, 6 and 12). The file is outside data that will replace a
 * whole budget, so nothing in it is believed.
 *
 * What one row says must be something the app can have written, or the file is refused. Rows that don't fit together are
 * another matter: rows sync one by one, so after two devices changed the same thing the app itself holds, and exports, a
 * transfer with one side or a payment in a deleted account. Those are accepted, and counted in `loose`.
 *
 * Errors never carry anything of the file: they could end up in a log.
 */
import type { TableName } from '../data/repository';
import { accountTotals, type MoneyOnHand, moneyOnHand } from './balances';
import { BILL_DISMISSED_PREFIX, budgetSettingId } from './budgetSettings';
import { checksumOf } from './checksum';
import { CURRENCIES, type CurrencyCode } from './currency';
import { FAVOURITE_PREFIX, favouriteValue, parseFavourites } from './favourites';
import { readReceipt, RECEIPT_PREFIX, receiptValue } from './receipts';
import { toIqd } from './money';
import { pacer, type Pause } from './pacer';
import { occurrenceAt } from './schedule';
import { ADJUSTMENT_NAME } from './importPlan';
import { impliedRate, isLiabilityTransfer } from './transfers';
import type {
  Account,
  Assignment,
  Budget,
  BudgetSetting,
  Category,
  CategoryGroup,
  Payee,
  RateEntry,
  ScheduledTransaction,
  Subtransaction,
  Target,
  Transaction,
  TransferShortcut,
} from './types';
import { utf8Length } from './utf8';
import { uuidv5 } from './uuid5';

export const MAX_BACKUP_BYTES = 50 * 1024 * 1024;
export const NOT_A_BACKUP = "This file isn't a Budget backup.";
export const BACKUP_TOO_NEW = 'This backup is from a newer version of Budget. Update the app first.';
export const BACKUP_DAMAGED = 'This backup is damaged, so nothing was changed.';
export const BACKUP_TOO_BIG = 'This file is too big to restore (over 50 MB).';

/** Whether the file of this text is too big to restore. It counts bytes; a letter has one to three of them. */
export const isTooBigToRestore = (text: string): boolean =>
  text.length > MAX_BACKUP_BYTES || (text.length * 3 > MAX_BACKUP_BYTES && utf8Length(text) > MAX_BACKUP_BYTES);

/** Its message is one of the four above, to be shown as it is. */
export class BackupError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'BackupError';
  }
}

type RowOf = {
  budgets: Budget;
  accounts: Account;
  category_groups: CategoryGroup;
  categories: Category;
  payees: Payee;
  scheduled_transactions: ScheduledTransaction;
  transactions: Transaction;
  subtransactions: Subtransaction;
  assignments: Assignment;
  transfer_shortcuts: TransferShortcut;
  rates: RateEntry;
  budget_settings: BudgetSetting;
};
export type BackupRows = { [T in TableName]: RowOf[T][] };

/** How many rows point at something that isn't in the file, or don't match the row they belong to. */
export type Loose = {
  /** Transactions in an account that is gone. No account shows them, but the budget still counts them. */
  noAccount: number;
  /** Transactions, parts of splits and assigned amounts in a category that is gone: "Needs a category", or ignored. */
  noCategory: number;
  /** Transactions whose payee is gone. They show without one. */
  noPayee: number;
  /** Categories whose group is gone. Plan doesn't show them. */
  noGroup: number;
  /** Transfer rows whose other side is gone or says something else. Each still counts in its own account. */
  noOtherSide: number;
  /** Splits whose parts don't add up. The rest "needs a category". */
  wrongSplit: number;
};

export type Backup = {
  exportedAt: string;
  budget: Budget;
  rows: BackupRows;
  loose: Loose;
  /** False for a file of an older app: nobody can tell then whether something is missing from it. */
  hasChecksum: boolean;
  /** Settings that can't be restored, since a character that the server refuses would be lost from them. */
  leftOut: number;
};

// ---------- Values ----------

type Check = (v: unknown) => boolean;
type Json = Record<string, unknown>;

const has = (o: object, key: string) => Object.prototype.hasOwnProperty.call(o, key);
const isObject = (v: unknown): v is Json => typeof v === 'object' && v !== null && !Array.isArray(v);
const hasExactly = (o: Json, keys: string[]) => Object.keys(o).length === keys.length && keys.every((k) => has(o, k));

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;
/** In small letters, as every client writes them: to the server, the same id in capitals is the same row. */
const isUuid: Check = (v) => typeof v === 'string' && v.length === 36 && UUID_RE.test(v);
const isText: Check = (v) => typeof v === 'string';
const isBoolean: Check = (v) => typeof v === 'boolean';
const isAmount: Check = Number.isSafeInteger;
const isPositive: Check = (v) => isAmount(v) && (v as number) > 0;
/** The server keeps these in 32 bits. */
const isCount: Check = (v) => Number.isInteger(v) && (v as number) >= 0 && (v as number) < 2 ** 31;
/** The rate implied by an odd exchange can round to 0 or be beyond the safe integers; the server keeps 64 bits. */
const isRate: Check = (v) => Number.isInteger(v) && (v as number) >= 0 && (v as number) < 2 ** 63;
const between =
  (min: number, max: number): Check =>
  (v) =>
    Number.isInteger(v) && (v as number) >= min && (v as number) <= max;
const oneOf = <T extends string>(...values: T[]): Check => {
  const known = new Set<unknown>(values);
  return (v) => known.has(v);
};
const orNull =
  (check: Check): Check =>
  (v) =>
    v === null || check(v);

const MONTH_RE = /^\d{4}-(0[1-9]|1[0-2])$/;
const isAnyMonth: Check = (v) => typeof v === 'string' && v.length === 7 && MONTH_RE.test(v);
/** Of an assignment or a target: the app counts these from the present month, and can't write one before the year 1000. */
const isMonth: Check = (v) => isAnyMonth(v) && (v as string) >= '1000';
const DAYS = [31, 28, 31, 30, 31, 30, 31, 31, 30, 31, 30, 31];
/** A day of the calendar. Any year: an import takes the dates it is given, also `05/01/0026`. */
const isDate: Check = (v) => {
  if (typeof v !== 'string' || v.length !== 10 || v[7] !== '-' || !isAnyMonth(v.slice(0, 7)) || !/^\d\d$/.test(v.slice(8))) return false;
  const [year, month, day] = [Number(v.slice(0, 4)), Number(v.slice(5, 7)), Number(v.slice(8))];
  const isLeap = year % 4 === 0 && (year % 100 !== 0 || year % 400 === 0);
  return day >= 1 && day <= (month === 2 && isLeap ? 29 : DAYS[month - 1]);
};
/** Also keeps the steps from one occurrence to the next within four-digit years, which occurrenceAt relies on. */
const isScheduleDate: Check = (v) => isDate(v) && (v as string) >= '1000' && (v as string) < '9000';
const isTime: Check = (v) => typeof v === 'string' && v.length === 5 && /^([01]\d|2[0-3]):[0-5]\d$/.test(v);
const INSTANT_RE = /T([01]\d|2[0-3]):[0-5]\d:[0-5]\d\.\d{3}Z$/;
/** As Date.toISOString writes it. */
const isInstant: Check = (v) => typeof v === 'string' && v.length === 24 && v >= '1000' && INSTANT_RE.test(v) && isDate(v.slice(0, 10));

const isTarget: Check = (v) => {
  // 0 as well: "Make it a plan" rounds the payment to dinars.
  if (!isObject(v) || !isAmount(v.amount) || (v.amount as number) < 0) return false;
  switch (v.type as Target['type']) {
    case 'monthly':
    case 'refill':
    case 'spending_limit':
      return hasExactly(v, ['type', 'amount']);
    case 'weekly':
      return hasExactly(v, ['type', 'amount', 'weekday']) && between(0, 6)(v.weekday);
    case 'by_date':
      return hasExactly(v, ['type', 'amount', 'date']) && isMonth(v.date);
    default:
      return false;
  }
};
const isFreq = oneOf('day', 'week', 'month', 'year');
const isRule: Check = (v) => isObject(v) && hasExactly(v, ['freq', 'every']) && isFreq(v.freq) && between(1, 99)(v.every);

/** What Postgres refuses in a text: the character 0, and half of a pair such as an emoji that was cut in two. */
const cleanText = (s: string) =>
  /[\0\ud800-\udfff]/.test(s)
    ? s.replace(/[\ud800-\udbff][\udc00-\udfff]|[\0\ud800-\udfff]/g, (c) => (c.length === 2 ? c : c === '\0' ? '' : '\ufffd'))
    : s;

// ---------- Tables ----------

type Column = {
  check: Check;
  /** Holds the id of a row, so it changes when the file goes into another budget. */
  isId: boolean;
  /** Set when a file of an older app may lack the column: what its rows then have. */
  absent?: unknown;
  /** Free text, which cleanText may repair. */
  isFree?: boolean;
  /** Of a column that holds an object: any other key comes from a newer app. */
  keys?: Set<string>;
};
const col = (check: Check, more: Partial<Column> = {}): Column => ({ check, isId: false, ...more });
const id = col(isUuid, { isId: true });
const idOrNull = col(orNull(isUuid), { isId: true });
const free = col(isText, { isFree: true });
const freeOrNull = col(orNull(isText), { isFree: true });
const amount = col(isAmount);
const flag = (absent: boolean) => col(isBoolean, { absent });
const count = col(isCount, { absent: 0 });
const isCurrency = oneOf(...(Object.keys(CURRENCIES) as CurrencyCode[]));

const base = { id, budgetId: id, updatedAt: col(isInstant), deleted: col((v) => v === false, { absent: false }) };

/** Every column of every table. A new one must be added here: a test compares this with the schema. */
export const BACKUP_SHAPES: { [T in TableName]: { [C in keyof RowOf[T]]-?: Column } } = {
  budgets: { ...base, name: free, baseCurrency: col(oneOf('IQD'), { absent: 'IQD' }) },
  accounts: {
    ...base,
    name: free,
    type: col(oneOf<Account['type']>('cash', 'card', 'wallet', 'liability')),
    currency: col(isCurrency),
    closed: flag(false),
    sort: count,
    icon: freeOrNull,
  },
  category_groups: { ...base, name: free, sort: count, hidden: flag(false) },
  categories: {
    ...base,
    groupId: id,
    name: free,
    sort: count,
    hidden: flag(false),
    icon: freeOrNull,
    color: freeOrNull,
    systemKey: col(orNull(oneOf('rta', 'bank_fees', 'fx_rate_change'))),
    target: col(orNull(isTarget), { keys: new Set(['type', 'amount', 'weekday', 'date']) }),
  },
  payees: { ...base, name: free, defaultCategoryId: idOrNull },
  scheduled_transactions: {
    ...base,
    accountId: id,
    transferAccountId: idOrNull,
    categoryId: idOrNull,
    payeeId: idOrNull,
    name: freeOrNull,
    amount,
    rule: col(isRule, { keys: new Set(['freq', 'every']) }),
    anchorDay: col(between(1, 31)),
    startDate: col(isScheduleDate),
    endDate: col(orNull(isScheduleDate)),
    maxCount: col(orNull(between(1, 2 ** 31 - 1))),
    enteredCount: count,
    nextDate: col(orNull(isDate)),
    remind: flag(false),
  },
  transactions: {
    ...base,
    accountId: id,
    date: col(isDate),
    time: col(orNull(isTime)),
    amount,
    amountIqd: amount,
    rateMilli: col(isRate, { absent: 1000 }),
    payeeId: idOrNull,
    categoryId: idOrNull,
    name: freeOrNull,
    kind: col(oneOf<Transaction['kind']>('normal', 'transfer', 'adjustment', 'revaluation', 'split'), { absent: 'normal' }),
    transferPeerId: idOrNull,
    transferAccountId: idOrNull,
    cleared: col(oneOf<Transaction['cleared']>('uncleared', 'cleared', 'reconciled'), { absent: 'uncleared' }),
    approved: flag(true),
    categorySource: col(oneOf<Transaction['categorySource']>('manual', 'learned', 'captured'), { absent: 'manual' }),
    flag: freeOrNull,
    // Added together with the table of schedules, after the first exports.
    scheduleId: { ...idOrNull, absent: null },
  },
  subtransactions: { ...base, transactionId: id, categoryId: id, amount, amountIqd: amount, name: freeOrNull },
  assignments: { ...base, categoryId: id, month: col(isMonth), amountIqd: amount },
  transfer_shortcuts: {
    ...base,
    name: free,
    fromAccountId: id,
    toAccountId: id,
    amount: col(orNull(isPositive)),
    fee: col(orNull(isPositive)),
  },
  rates: {
    ...base,
    currency: col((v) => v !== 'IQD' && isCurrency(v)),
    rateMilli: col(isPositive),
    source: col(oneOf('live', 'manual')),
    effectiveAt: col(isInstant),
    cleared: flag(false),
  },
  budget_settings: { ...base, key: col(isText), value: col(isText) },
};

const TABLES = Object.keys(BACKUP_SHAPES) as TableName[];
/** Tables that the first exports didn't have yet. */
const ADDED_LATER = new Set<TableName>(['scheduled_transactions', 'budget_settings']);
const COLUMNS = Object.fromEntries(TABLES.map((t) => [t, Object.entries(BACKUP_SHAPES[t])])) as Record<TableName, [string, Column][]>;

// ---------- Reading ----------

const damaged = () => new BackupError(BACKUP_DAMAGED);
function must(isRight: boolean): asserts isRight {
  if (!isRight) throw damaged();
}

/** Calls `fn` for every row, with a pause now and then so that a large file doesn't freeze the app. */
async function eachRow<T>(rows: T[], pause: Pause, fn: (row: T) => void): Promise<void> {
  for (let i = 0; i < rows.length; i++) {
    if (i % 64 === 63) await pause();
    fn(rows[i]);
  }
}

/** How exportJson begins, to tell a backup that was cut off from a file that never was one. */
const BEGINNING_RE = /^\s*\{\s*"version"\s*:\s*\d+\s*,\s*"exportedAt"\s*:/;

function parseFile(text: string): Json {
  // A text never has more characters than bytes, so this refuses no file that is small enough.
  if (text.length > MAX_BACKUP_BYTES) throw new BackupError(BACKUP_TOO_BIG);
  let file: unknown;
  try {
    file = JSON.parse(text.charCodeAt(0) === 0xfeff ? text.slice(1) : text);
  } catch {
    // Not the error itself: it quotes the file.
    throw new BackupError(BEGINNING_RE.test(text.slice(0, 200)) ? BACKUP_DAMAGED : NOT_A_BACKUP);
  }
  if (!isObject(file) || !has(file, 'version') || !has(file, 'exportedAt')) throw new BackupError(NOT_A_BACKUP);
  must(isPositive(file.version));
  if ((file.version as number) > 1) throw new BackupError(BACKUP_TOO_NEW);
  return file;
}

/** Before any other check, so that a newer file is called that, and not damaged for a value this version doesn't know. */
async function refuseUnknown(file: Json, pause: Pause): Promise<void> {
  const check = (names: string[], known: Set<string>) => {
    for (const n of names) if (!known.has(n)) throw new BackupError(BACKUP_TOO_NEW);
  };
  check(Object.keys(file), new Set(['version', 'exportedAt', 'checksum', 'budget', ...TABLES]));
  for (const t of TABLES) {
    const known = new Set(COLUMNS[t].map(([name]) => name));
    const nested = COLUMNS[t].filter(([, c]) => c.keys);
    const rows = [...(t === 'budgets' ? [file.budget] : []), ...(Array.isArray(file[t]) ? file[t] : [])];
    await eachRow(rows, pause, (row) => {
      if (!isObject(row)) return;
      check(Object.keys(row), known);
      for (const [name, c] of nested) if (isObject(row[name])) check(Object.keys(row[name]), c.keys!);
    });
  }
}

/** The rows of a table, each value of the right type, each id there once. */
async function readTable<T extends TableName>(name: T, list: unknown, pause: Pause): Promise<RowOf[T][]> {
  must(Array.isArray(list));
  const columns = COLUMNS[name];
  const first: unknown = list[0];
  // A column that an older app didn't have is missing from every row; missing from some, it was lost.
  const missing = new Set(isObject(first) ? columns.filter(([c]) => !has(first, c)).map(([c]) => c) : []);
  must(columns.every(([c, column]) => !missing.has(c) || 'absent' in column));
  const seen = new Set<unknown>();
  const out: Json[] = [];
  await eachRow(list, pause, (row: unknown) => {
    must(isObject(row));
    const clean: Json = {};
    for (const [c, column] of columns) {
      must(has(row, c) !== missing.has(c));
      let v = missing.has(c) ? column.absent : row[c];
      must(column.check(v));
      if (column.isFree && v !== null) v = cleanText(v as string);
      clean[c] = v === 0 ? 0 : v; // never −0
    }
    must(!seen.has(clean.id));
    seen.add(clean.id);
    out.push(clean);
  });
  return out as unknown as RowOf[T][];
}

// ---------- One row ----------

/**
 * How far the dinar value of an import's balance adjustment may be from its amount at its rate: it is the sum of the
 * values of the imported rows, each rounded by up to half a dinar, and a 10 MB file holds fewer than half a million rows.
 */
const IMPORT_ROUNDING = 250_000;
/** Its id is a name-based one (version 5), but so is every id that was restored into another budget: hence the name too. */
const isImportAdjustment = (t: Transaction) => t.kind === 'adjustment' && t.id[14] === '5' && t.name === ADJUSTMENT_NAME;

/** Whether amount, dinar value and rate belong together, for the currency of the account. */
function isWorth(t: Transaction, { currency }: Account): boolean {
  if (currency === 'IQD') return t.rateMilli === 1000 && t.amountIqd === t.amount;
  if (t.kind === 'revaluation') return true;
  const iqd = toIqd(t.amount, currency, t.rateMilli);
  if (isImportAdjustment(t)) return Math.abs(iqd - t.amountIqd) <= IMPORT_ROUNDING;
  // One side of an exchange has the rate that its two amounts imply, rounded.
  return iqd === t.amountIqd || (t.kind === 'transfer' && impliedRate(t.amount, currency, t.amountIqd) === t.rateMilli);
}

function isTransaction(t: Transaction, accounts: Map<string, Account>): boolean {
  const account = accounts.get(t.accountId);
  if (account && !isWorth(t, account)) return false;
  if (t.kind === 'transfer') {
    if (t.transferPeerId === null || t.transferPeerId === t.id) return false;
    if (t.transferAccountId === null || t.transferAccountId === t.accountId || t.amount === 0) return false;
    if (t.amount < 0 ? t.amountIqd > 0 : t.amountIqd < 0) return false;
    // Only the own side of a transfer with an "I owe" account has a category.
    const other = accounts.get(t.transferAccountId);
    return t.categoryId === null || (account?.type !== 'liability' && (!other || other.type === 'liability'));
  }
  if (t.transferPeerId !== null || t.transferAccountId !== null) return false;
  if (t.kind === 'split') return t.categoryId === null;
  if (t.kind === 'revaluation') return t.amount === 0 && (!account || (account.currency !== 'IQD' && account.type !== 'liability'));
  return true;
}

function isSchedule(s: ScheduledTransaction, accounts: Map<string, Account>): boolean {
  if (s.amount === 0 || s.anchorDay !== Number(s.startDate.slice(8)) || (s.endDate !== null && s.endDate < s.startDate)) return false;
  if (s.transferAccountId !== null) {
    if (s.transferAccountId === s.accountId || s.amount > 0 || s.payeeId !== null) return false;
    const from = accounts.get(s.accountId);
    const to = accounts.get(s.transferAccountId);
    if (from && to && (from.currency !== to.currency || (s.categoryId !== null && !isLiabilityTransfer(from, to)))) return false;
  }
  try {
    return occurrenceAt(s, s.enteredCount) === s.nextDate;
  } catch {
    return false; // counted to a day that no calendar has
  }
}

function parseJson(text: string): unknown {
  try {
    return JSON.parse(text);
  } catch {
    return undefined;
  }
}

function isSetting(s: BudgetSetting): boolean {
  if (s.key.startsWith(RECEIPT_PREFIX)) return true; // see isBadReceipt
  if (s.id !== budgetSettingId(s.budgetId, s.key)) return false;
  if (s.key.startsWith(BILL_DISMISSED_PREFIX)) return s.value === '1';
  if (!s.key.startsWith(FAVOURITE_PREFIX)) return true; // of a newer app, which this one leaves alone as well
  const value = parseJson(s.value);
  if (!isObject(value)) return false;
  if (value.v !== 1) return isPositive(value.v);
  const [f] = parseFavourites([s]);
  return f !== undefined && isUuid(f.accountId) && orNull(isUuid)(f.payeeId) && orNull(isUuid)(f.categoryId);
}

/** The row of a photo that can't be used. It is no reason to refuse a budget, so such a row is left out. */
function isBadReceipt(s: BudgetSetting): boolean {
  if (!s.key.startsWith(RECEIPT_PREFIX)) return false;
  if (s.id !== budgetSettingId(s.budgetId, s.key)) return true;
  const value = parseJson(s.value);
  if (isObject(value) && value.v !== 1) return !isPositive(value.v); // of a newer app
  const found = readReceipt(s);
  return !found || !isUuid(found.receipt.transactionId) || !isInstant(found.receipt.addedAt) || !orNull(isInstant)(found.removedAt);
}

// ---------- The rows together ----------

/** All sums the app makes stay exact when even the sum of all sizes does. */
function sizeSum() {
  let sum = 0;
  return (n: number) => {
    sum += Math.abs(n);
    must(sum <= Number.MAX_SAFE_INTEGER);
  };
}

const isOtherSide = (t: Transaction, o: Transaction | undefined) =>
  o !== undefined &&
  o.kind === 'transfer' &&
  o.transferPeerId === t.id &&
  o.accountId === t.transferAccountId &&
  o.transferAccountId === t.accountId &&
  o.date === t.date &&
  o.amountIqd + t.amountIqd === 0;

async function checkTogether(rows: BackupRows, pause: Pause): Promise<Loose> {
  const loose: Loose = { noAccount: 0, noCategory: 0, noPayee: 0, noGroup: 0, noOtherSide: 0, wrongSplit: 0 };
  const accounts = new Map(rows.accounts.map((a) => [a.id, a]));
  const categories = new Set(rows.categories.map((c) => c.id));
  const groups = new Set(rows.category_groups.map((g) => g.id));
  const payees = new Set(rows.payees.map((p) => p.id));
  const transactions = new Map(rows.transactions.map((t) => [t.id, t]));
  const [addAmount, addIqd, addAssigned] = [sizeSum(), sizeSum(), sizeSum()];

  // More than one is what setting up on two devices at once gives; the app adds the other two when they are missing.
  must(rows.categories.some((c) => c.systemKey === 'rta'));
  for (const c of rows.categories) if (!groups.has(c.groupId)) loose.noGroup++;

  await eachRow(rows.scheduled_transactions, pause, (s) => must(isSchedule(s, accounts)));

  const parts = new Map<string, { amount: number; iqd: number }>();
  await eachRow(rows.subtransactions, pause, (s) => {
    addAmount(s.amount);
    addIqd(s.amountIqd);
    // The app ignores parts whose split is gone.
    if (transactions.get(s.transactionId)?.kind !== 'split') return;
    if (!categories.has(s.categoryId)) loose.noCategory++;
    const sum = parts.get(s.transactionId) ?? { amount: 0, iqd: 0 };
    sum.amount += s.amount;
    sum.iqd += s.amountIqd;
    parts.set(s.transactionId, sum);
  });

  await eachRow(rows.transactions, pause, (t) => {
    must(isTransaction(t, accounts));
    addAmount(t.amount);
    addIqd(t.amountIqd);
    if (!accounts.has(t.accountId)) loose.noAccount++;
    if (t.categoryId !== null && !categories.has(t.categoryId)) loose.noCategory++;
    if (t.payeeId !== null && !payees.has(t.payeeId)) loose.noPayee++;
    if (t.kind === 'transfer' && !isOtherSide(t, transactions.get(t.transferPeerId!))) loose.noOtherSide++;
    if (t.kind === 'split') {
      const sum = parts.get(t.id);
      if (sum?.amount !== t.amount || sum.iqd !== t.amountIqd) loose.wrongSplit++;
    }
  });

  const assigned = new Set<string>();
  await eachRow(rows.assignments, pause, (a) => {
    const key = `${a.categoryId}|${a.month}`;
    must(!assigned.has(key));
    assigned.add(key);
    addAssigned(a.amountIqd);
    if (!categories.has(a.categoryId)) loose.noCategory++;
  });

  must(rows.transfer_shortcuts.every((s) => s.fromAccountId !== s.toAccountId));
  must(rows.rates.every((r) => r.source === 'manual' || !r.cleared));
  await eachRow(rows.budget_settings, pause, (s) => must(isSetting(s)));
  return loose;
}

/**
 * The settings as the server takes them. Half an emoji can be replaced: that breaks no JSON, and the id of a setting is made
 * from its key as if it had been. Without a character 0 the id would belong to another key, so such a setting is left out, as is a
 * photo that can't be used.
 */
const cleanSettings = (settings: BudgetSetting[]): BudgetSetting[] =>
  settings.filter((s) => !isBadReceipt(s) && !`${s.key}${s.value}`.includes('\0')).map((s) => ({ ...s, key: cleanText(s.key), value: cleanText(s.value) }));

/**
 * The budget that the app uses, of the rows in `budgets`. There are more when the app was set up, failed to remember the new
 * budget's id and was set up again: each try writes a row. The app goes on with the one whose id it remembered, so all
 * categories belong to that one (there are always some), and nothing reads the others again.
 */
export const presentBudget = (budgets: Budget[], categories: Pick<Category, 'budgetId'>[]): Budget | undefined =>
  categories.length === 0 ? budgets[0] : budgets.find((b) => b.id === categories[0].budgetId);

/**
 * The backup in `text`, checked completely. Throws a BackupError when it is not one, or not a good one. `text` must come
 * from a strict UTF-8 decoder: a lenient one hides damaged bytes in names.
 */
export async function readBackup(text: string, pause: Pause = pacer()): Promise<Backup> {
  const file = parseFile(text);
  await refuseUnknown(file, pause);
  const { exportedAt } = file;
  must(isInstant(exportedAt));

  const tables: Partial<Record<TableName, unknown[]>> = {};
  for (const t of TABLES) tables[t] = await readTable(t, has(file, t) || !ADDED_LATER.has(t) ? file[t] : [], pause);
  const rows = tables as BackupRows;

  must(rows.budgets.every((b) => b.budgetId === b.id));
  // Older exports took the first of two rows for the budget, so `budget` may be any of them.
  const [stated] = await readTable('budgets', [file.budget], pause);
  must(rows.budgets.some((b) => COLUMNS.budgets.every(([c]) => b[c as keyof Budget] === stated[c as keyof Budget])));
  const budget = presentBudget(rows.budgets, rows.categories);
  must(budget !== undefined);
  rows.budgets = [budget];
  for (const t of TABLES) await eachRow<{ budgetId: string }>(rows[t], pause, (r) => must(r.budgetId === budget.id));
  const loose = await checkTogether(rows, pause);
  // Last, when the values are known to be of the right kind. Of the file as it is: the rows above are cleaned.
  const hasChecksum = has(file, 'checksum');
  must(!hasChecksum || file.checksum === (await checksumOf(file, pause)));
  const settings = rows.budget_settings;
  rows.budget_settings = cleanSettings(settings);
  return { exportedAt: exportedAt as string, budget, rows, loose, hasChecksum, leftOut: settings.length - rows.budget_settings.length };
}

// ---------- Summary ----------

export type BackupSummary = MoneyOnHand & {
  name: string;
  accounts: number;
  /** Without Ready to Assign and Rate change, which the app doesn't show as categories. */
  categories: number;
  /** Without revaluations, as in a register. A transfer counts in both accounts. */
  transactions: number;
  /** YYYY-MM-DD of the latest of these transactions; null without any. */
  latestDate: string | null;
};

/** What the screen shows of a budget: of a file (`backup.rows`) and of the app now (the same tables from the repository). */
export function summarise(rows: Pick<BackupRows, 'budgets' | 'accounts' | 'categories' | 'transactions' | 'rates'>): BackupSummary {
  let transactions = 0;
  let latestDate: string | null = null;
  for (const t of rows.transactions) {
    if (t.kind === 'revaluation') continue;
    transactions++;
    if (latestDate === null || t.date > latestDate) latestDate = t.date;
  }
  return {
    name: presentBudget(rows.budgets, rows.categories)?.name ?? '',
    accounts: rows.accounts.length,
    categories: rows.categories.filter((c) => c.systemKey !== 'rta' && c.systemKey !== 'fx_rate_change').length,
    transactions,
    latestDate,
    ...moneyOnHand(rows.accounts, accountTotals(rows.transactions), rows.rates),
  };
}

/** The app's transactions that are later than `latestDate` of the file: a restore removes them. */
export const countLater = (transactions: Transaction[], latestDate: string | null): number =>
  transactions.filter((t) => t.kind !== 'revaluation' && (latestDate === null || t.date > latestDate)).length;

// ---------- Another budget ----------

const RESTORE_NAMESPACE = 'b7d0c5e4-2f19-4a86-9c3b-60e8f1a2d735';
const BILL_KEY_RE = /^((?:week|month|year)\|[A-Z]{3}\|)([pnc]):([\s\S]*)$/;

/**
 * The backup as rows of the budget `budgetId`. The same one when it is from that budget; otherwise every id is a new one,
 * always the same for the same budget and file. `leftOut` counts the settings that `backup` lacks already and
 * those that may hold ids where this version can't find them.
 */
export async function remapBackup(backup: Backup, budgetId: string, pause: Pause = pacer()): Promise<{ backup: Backup; leftOut: number }> {
  if (backup.budget.id === budgetId) return { backup, leftOut: backup.leftOut };
  const known = new Map([[backup.budget.id, budgetId]]);
  const newId = (old: string): string => {
    let next = known.get(old);
    if (next === undefined) known.set(old, (next = uuidv5(`${budgetId}|${old}`, RESTORE_NAMESPACE)));
    return next;
  };
  const newIdOrNull = (old: string | null) => (old === null ? null : newId(old));

  const tables: Partial<Record<TableName, unknown[]>> = {};
  for (const t of TABLES) {
    const ids = COLUMNS[t].filter(([, c]) => c.isId).map(([name]) => name);
    const out: Json[] = [];
    await eachRow(backup.rows[t] as unknown as Json[], pause, (row) => {
      const next = { ...row };
      for (const name of ids) next[name] = newIdOrNull(row[name] as string | null);
      out.push(next);
    });
    tables[t] = out;
  }
  const rows = tables as BackupRows;

  /** The setting with the ids inside its key or value replaced; null when it may hold some that can't be found. */
  const remapSetting = (s: BudgetSetting): BudgetSetting | null => {
    let { key, value } = s;
    if (key.startsWith(BILL_DISMISSED_PREFIX)) {
      const m = BILL_KEY_RE.exec(key.slice(BILL_DISMISSED_PREFIX.length));
      if (!m || (m[2] !== 'n' && !isUuid(m[3]))) return null;
      if (m[2] !== 'n') key = `${BILL_DISMISSED_PREFIX}${m[1]}${m[2]}:${newId(m[3])}`;
    } else if (key.startsWith(RECEIPT_PREFIX)) {
      const found = readReceipt(s);
      if (!found) return null;
      const { receipt, removedAt } = found;
      key = RECEIPT_PREFIX + newId(receipt.id);
      value = receiptValue({ ...receipt, transactionId: newId(receipt.transactionId) }, removedAt ?? undefined);
    } else {
      const [f] = parseFavourites([s]);
      if (!f) return null;
      value = favouriteValue({ ...f, accountId: newId(f.accountId), payeeId: newIdOrNull(f.payeeId), categoryId: newIdOrNull(f.categoryId) });
    }
    return { ...s, id: budgetSettingId(budgetId, key), budgetId, key, value };
  };
  rows.budget_settings = [];
  await eachRow(backup.rows.budget_settings, pause, (s) => {
    const next = remapSetting(s);
    if (next) rows.budget_settings.push(next);
  });
  return {
    backup: { ...backup, budget: rows.budgets[0], rows },
    leftOut: backup.leftOut + backup.rows.budget_settings.length - rows.budget_settings.length,
  };
}
