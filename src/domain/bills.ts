import { categoryName } from './budget';
import type { CurrencyCode } from './currency';
import { toIqd } from './money';
import { effectiveRate } from './rates';
import { addMonths } from './reports';
import { occurrenceAt, shiftDays } from './schedule';
import { normaliseText } from './search';
import type { Account, Category, Payee, RateEntry, ScheduledTransaction, Transaction } from './types';

export type BillInput = {
  accounts: Account[];
  categories: Category[];
  payees: Payee[];
  transactions: Transaction[];
  schedules: ScheduledTransaction[];
  rates: RateEntry[];
};

export type BillFreq = 'week' | 'month' | 'year';

export type BillSuggestion = {
  /** `key|latestTransactionId`: unique, the list key. */
  id: string;
  /** `{freq}|{currency}|{groupKey}`: what "Not a bill" dismisses. */
  key: string;
  name: string;
  payeeId: string | null;
  currency: CurrencyCode;
  accountId: string;
  categoryId: string | null;
  rule: { freq: BillFreq; every: 1 };
  /** The run's median, positive, in the account currency's minor units. */
  typicalAmount: number;
  typicalIqd: number | null;
  count: number;
  latestTransactionId: string;
  latestDate: string;
  nextDate: string;
};

type Group = { currency: CurrencyCode; groupKey: string; rows: Transaction[] };

const cmp = (a: string, b: string) => (a < b ? -1 : a > b ? 1 : 0);

/** `date` moved back `months` calendar months, its day clamped to that month's last day (like schedules). */
function monthsBack(date: string, months: number): string {
  const month = addMonths(date.slice(0, 7), -months);
  const last = shiftDays(`${addMonths(month, 1)}-01`, -1);
  const day = date.slice(8, 10);
  return day <= last.slice(8, 10) ? `${month}-${day}` : last;
}

/** UTC day number of a YYYY-MM-DD date, as schedule.ts counts days. */
const dayNumber = (date: string) =>
  Date.UTC(Number(date.slice(0, 4)), Number(date.slice(5, 7)) - 1, Number(date.slice(8, 10))) / 86_400_000;

/** Per-call date memo: histories repeat a few hundred dates many times over. */
function dateMath() {
  const days = new Map<string, number>();
  const back = new Map<string, number>();
  const day = (date: string) => {
    let d = days.get(date);
    if (d === undefined) days.set(date, (d = dayNumber(date)));
    return d;
  };
  const dayBack = (date: string, months: number) => {
    const k = `${date}|${months}`;
    let d = back.get(k);
    if (d === undefined) back.set(k, (d = day(monthsBack(date, months))));
    return d;
  };
  /** Whether `older` is one step of `freq` before `newer` (Ruling 5). */
  const fits = (freq: BillFreq, older: string, newer: string): boolean => {
    switch (freq) {
      case 'week': {
        const gap = day(newer) - day(older);
        return gap >= 6 && gap <= 8;
      }
      case 'month':
        return Math.abs(day(older) - dayBack(newer, 1)) <= 3;
      case 'year':
        return Math.abs(day(older) - dayBack(newer, 12)) <= 7;
    }
  };
  return fits;
}
type Fits = ReturnType<typeof dateMath>;

const FREQ_ORDER: BillFreq[] = ['month', 'week', 'year'];
const MIN_RUN: Record<BillFreq, number> = { week: 3, month: 3, year: 2 };

/** Amount similarity (Ruling 7); returns the run's lower median, or null when the amounts are too far apart. */
function typicalOf(run: Transaction[]): number | null {
  const amounts = run.map((t) => Math.abs(t.amount)).sort((a, b) => a - b);
  const median = amounts[(amounts.length - 1) >> 1];
  const ok =
    amounts.length < 4 ? amounts.every((a) => a === median) : amounts.every((a) => 10 * Math.abs(a - median) <= median);
  return ok ? median : null;
}

/** The longest run back from the newest row of `cluster` (newest first) for the first rhythm that qualifies. */
function findRun(cluster: Transaction[], fits: Fits): { freq: BillFreq; run: Transaction[]; typical: number } | null {
  for (const freq of FREQ_ORDER) {
    const run = [cluster[0]];
    for (let i = 1; i < cluster.length && fits(freq, cluster[i].date, run[run.length - 1].date); i++) run.push(cluster[i]);
    if (run.length < MIN_RUN[freq]) continue;
    const typical = typicalOf(run);
    if (typical !== null) return { freq, run, typical };
  }
  return null;
}

/** Amount clusters (Ruling 4): the newest unused row anchors a cluster of unused rows within ±10%. Newest first in, newest first out. */
function clustersOf(rows: Transaction[]): Transaction[][] {
  const used = new Array<boolean>(rows.length).fill(false);
  const amounts = rows.map((t) => Math.abs(t.amount));
  const out: Transaction[][] = [];
  for (let i = 0; i < rows.length; i++) {
    if (used[i]) continue;
    const anchor = amounts[i];
    const cluster: Transaction[] = [];
    for (let j = i; j < rows.length; j++) {
      if (used[j] || 10 * Math.abs(amounts[j] - anchor) > anchor) continue;
      used[j] = true;
      cluster.push(rows[j]);
    }
    out.push(cluster);
  }
  return out;
}

/**
 * Unscheduled spending that repeats weekly, monthly or yearly and is still running (spec Rulings 1–12).
 * All qualifying suggestions, sorted by `nextDate`, then name, then id; `dismissed` holds suggestion keys.
 */
export function detectBills(input: BillInput, today: string, dismissed?: ReadonlySet<string>): BillSuggestion[] {
  const accountById = new Map(input.accounts.map((a) => [a.id, a]));
  const categoryById = new Map(input.categories.map((c) => [c.id, c]));
  const payeeById = new Map(input.payees.map((p) => [p.id, p]));

  // Ruling 3: keys blocked by a live schedule.
  const blocked = new Set<string>();
  for (const s of input.schedules) {
    if (s.deleted || s.nextDate === null) continue;
    const name = s.name === null ? '' : normaliseText(s.name);
    if (s.payeeId !== null) blocked.add(`p:${s.payeeId}`);
    else if (name !== '') blocked.add(`n:${name}`);
    else if (s.categoryId !== null) blocked.add(`c:${s.categoryId}`);
    // The same bill may be recorded by memo, without the payee.
    const payeeName = s.payeeId === null ? '' : normaliseText(payeeById.get(s.payeeId)?.name ?? '');
    if (payeeName !== '') blocked.add(`n:${payeeName}`);
  }
  // And the reverse: a blocked name also blocks the payee called that.
  for (const p of input.payees) if (blocked.has(`n:${normaliseText(p.name)}`)) blocked.add(`p:${p.id}`);

  // Rulings 1–2: candidate rows grouped by currency and payee / memo / category.
  const groups = new Map<string, Group>();
  for (const t of input.transactions) {
    if (t.deleted || t.kind !== 'normal' || t.amount >= 0 || t.scheduleId !== null || t.date > today) continue;
    const account = accountById.get(t.accountId);
    if (!account || account.deleted) continue;
    const name = t.name === null ? '' : normaliseText(t.name);
    const groupKey =
      t.payeeId !== null ? `p:${t.payeeId}` : name !== '' ? `n:${name}` : t.categoryId !== null ? `c:${t.categoryId}` : null;
    if (groupKey === null || blocked.has(groupKey)) continue;
    const id = `${account.currency}|${groupKey}`;
    let g = groups.get(id);
    if (!g) groups.set(id, (g = { currency: account.currency, groupKey, rows: [] }));
    g.rows.push(t);
  }

  const fits = dateMath();
  const out: BillSuggestion[] = [];
  for (const g of groups.values()) {
    g.rows.sort((a, b) => cmp(b.date, a.date) || cmp(b.id, a.id));
    for (const cluster of clustersOf(g.rows)) {
      const found = findRun(cluster, fits);
      if (!found) continue;
      const { freq, run, typical } = found;
      const latest = run[0];
      const nextDate = occurrenceAt(
        {
          rule: { freq, every: 1 },
          startDate: latest.date,
          anchorDay: Number(latest.date.slice(8, 10)),
          endDate: null,
          maxCount: null,
        },
        1,
      )!;
      if (nextDate <= today) continue;
      if (accountById.get(latest.accountId)!.closed) continue;
      const key = `${freq}|${g.currency}|${g.groupKey}`;
      if (dismissed?.has(key)) continue;
      const payee = latest.payeeId === null ? undefined : payeeById.get(latest.payeeId);
      const category = latest.categoryId === null ? undefined : categoryById.get(latest.categoryId);
      const name = payee?.name ?? (latest.name?.trim() || (category ? categoryName(category) : ''));
      const rate = effectiveRate(g.currency, input.rates);
      out.push({
        id: `${key}|${latest.id}`,
        key,
        name,
        payeeId: latest.payeeId,
        currency: g.currency,
        accountId: latest.accountId,
        categoryId: latest.categoryId,
        rule: { freq, every: 1 },
        typicalAmount: typical,
        typicalIqd: rate === null ? null : toIqd(typical, g.currency, rate),
        count: run.length,
        latestTransactionId: latest.id,
        latestDate: latest.date,
        nextDate,
      });
    }
  }
  return out.sort((a, b) => cmp(a.nextDate, b.nextDate) || cmp(a.name, b.name) || cmp(a.id, b.id));
}
