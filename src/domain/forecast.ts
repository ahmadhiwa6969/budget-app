import { computeBudget } from './budget';
import type { CurrencyCode } from './currency';
import { divRoundHalfAway, toIqd } from './money';
import { effectiveRate } from './rates';
import { addMonths, firstBudgetMonth, incomeVsSpending, moneyPicture, type ReportInput } from './reports';
import { monthlyEquivalent, occurrencesBetween, shiftDays } from './schedule';
import { monthlyNeed } from './targets';
import type { Account, ScheduledTransaction } from './types';

export type Horizon = 3 | 6 | 12;
export const HORIZONS: Horizon[] = [3, 6, 12];

const MONTH_NAMES = [
  'January', 'February', 'March', 'April', 'May', 'June',
  'July', 'August', 'September', 'October', 'November', 'December',
];

/** `'2029-07'` ⇒ `'July 2029'`. */
export function monthLabel(month: string): string {
  return `${MONTH_NAMES[Number(month.slice(5, 7)) - 1]} ${month.slice(0, 4)}`;
}

const monthOf = (date: string) => date.slice(0, 7);
const isLiability = (a: Account) => a.type === 'liability';
const byOrder = (a: { sort: number; id: string }, b: { sort: number; id: string }) =>
  a.sort - b.sort || (a.id < b.id ? -1 : a.id > b.id ? 1 : 0);

/** The last day of the month a budget's first month may start on and still count as a complete month. */
const FULL_MONTH_START_DAY = 3;

/**
 * True when the budget's first month started early enough to count as complete: its earliest live row in a
 * wallet (any kind, starting balances included) is on day 1–3. A month with only assignments is partial.
 */
function firstMonthIsComplete(input: ReportInput, first: string): boolean {
  const wallets = new Set(input.accounts.filter((a) => !isLiability(a)).map((a) => a.id));
  let earliest: string | null = null;
  for (const t of input.transactions)
    if (!t.deleted && wallets.has(t.accountId) && monthOf(t.date) === first && (earliest === null || t.date < earliest)) earliest = t.date;
  return earliest !== null && Number(earliest.slice(8, 10)) <= FULL_MONTH_START_DAY;
}

/**
 * The complete months the pace comes from: max(first complete budget month, current − 3) … current − 1,
 * oldest first. The first budget month counts only when it started on day 1–3; otherwise the pace starts
 * the month after.
 */
export function paceMonths(input: ReportInput, currentMonth: string): string[] {
  let first = firstBudgetMonth(input);
  if (first === null) return [];
  if (!firstMonthIsComplete(input, first)) first = addMonths(first, 1);
  const earliest = addMonths(currentMonth, -3);
  const out: string[] = [];
  for (let m = first > earliest ? first : earliest; m < currentMonth; m = addMonths(m, 1)) out.push(m);
  return out;
}

/** Σ monthly need of every visible, non-system category target in `currentMonth`. */
export function targetsMonthlyNeed(input: ReportInput, currentMonth: string): number {
  const view = computeBudget(input, currentMonth);
  let sum = 0;
  for (const c of input.categories) {
    if (c.deleted || c.systemKey || c.hidden || !c.target) continue;
    sum += monthlyNeed(c.target, currentMonth, view.rows[c.id]?.carried ?? 0);
  }
  return sum;
}

export type DebtLine = {
  accountId: string;
  name: string;
  currency: CurrencyCode;
  /** Native minor units, > 0. */
  owed: number;
  /** Valued like "You owe": current rate, booked IQD without one. */
  owedIqd: number;
  /** Native average payment over the pace months. */
  payment: number;
  paymentIqd: number;
};

function debtLinesOver(input: ReportInput, months: string[]): DebtLine[] {
  const pace = new Set(months);
  const sums = new Map<string, { balance: number; iqd: number; paid: number; paidIqd: number }>();
  for (const t of input.transactions) {
    if (t.deleted) continue;
    const s = sums.get(t.accountId) ?? { balance: 0, iqd: 0, paid: 0, paidIqd: 0 };
    s.balance += t.amount;
    s.iqd += t.amountIqd;
    if (t.kind === 'transfer' && t.amount > 0 && pace.has(monthOf(t.date))) {
      s.paid += t.amount;
      s.paidIqd += t.amountIqd;
    }
    sums.set(t.accountId, s);
  }
  const avg = (total: number) => (months.length === 0 ? 0 : divRoundHalfAway(total, months.length));
  return input.accounts
    .filter((a) => !a.deleted && isLiability(a))
    .sort(byOrder)
    .flatMap((a) => {
      const s = sums.get(a.id) ?? { balance: 0, iqd: 0, paid: 0, paidIqd: 0 };
      const owed = -s.balance;
      if (owed <= 0) return [];
      const rate = effectiveRate(a.currency, input.rates);
      return [{
        accountId: a.id,
        name: a.name,
        currency: a.currency,
        owed,
        owedIqd: rate === null ? -s.iqd : toIqd(owed, a.currency, rate),
        payment: avg(s.paid),
        paymentIqd: avg(s.paidIqd),
      }];
    });
}

/** "I owe" accounts that owe something, in `sort` order, with their average payment over the pace months. */
export function debtLines(input: ReportInput, currentMonth: string): DebtLine[] {
  return debtLinesOver(input, paceMonths(input, currentMonth));
}

/**
 * The category of the newest (date, time, id) payment to `accountId`: a live on-budget transfer row going
 * out to it, whose category is live and not a system category. Null when there is none.
 */
export function lastPaymentCategory(input: ReportInput, accountId: string): string | null {
  const offBudget = new Set(input.accounts.filter(isLiability).map((a) => a.id));
  const cats = new Set(input.categories.filter((c) => !c.deleted && !c.systemKey).map((c) => c.id));
  let best: ReportInput['transactions'][number] | null = null;
  for (const t of input.transactions) {
    if (t.deleted || t.kind !== 'transfer' || t.transferAccountId !== accountId || t.amount >= 0) continue;
    if (offBudget.has(t.accountId) || t.categoryId === null || !cats.has(t.categoryId)) continue;
    if (
      best === null ||
      (t.date.localeCompare(best.date) || (t.time ?? '').localeCompare(best.time ?? '') || (t.id < best.id ? -1 : t.id > best.id ? 1 : 0)) > 0
    )
      best = t;
  }
  return best?.categoryId ?? null;
}

export type ForecastPoint = { month: string; wallets: number; netWorth: number };
export type DebtOutlook = { kind: 'paidOffBy'; month: string } | { kind: 'someUnpaid' };
export type Forecast =
  | { kind: 'needsHistory' }
  | {
      kind: 'ready';
      monthsUsed: number;
      income: number;
      spending: number;
      basis: 'history' | 'targets';
      net: number;
      points: ForecastPoint[];
      /** The first projected month with wallets below 0, inside the horizon only. */
      runOutMonth: string | null;
      /** Only when the pace is positive and there are debts. */
      debts: DebtOutlook | null;
      /** True when a live, unfinished schedule moves wallets in the window or changes the pace. */
      scheduled: boolean;
    };

export type ScheduledForecastInput = { schedules: ScheduledTransaction[]; today: string };

/** The last day of `month` (YYYY-MM). */
const monthEnd = (month: string) => shiftDays(`${addMonths(month, 1)}-01`, -1);

/**
 * Decision 18. `byPoint[n-1]` is the cumulative wallet IQD effect of scheduled occurrences dated after
 * today through the end of month current+n. Per occurrence: a normal row on a wallet is its IQD value at
 * the current rate; wallet → "I owe" is the amount (negative); "I owe" → wallet is +|amount|; wallet ↔
 * wallet and rows on "I owe" accounts only are 0. `incomeEq` / `spendingEq` are monthly equivalents (IQD)
 * of positive normal wallet rows / negative normal wallet rows plus wallet → "I owe" transfers.
 * Schedules that cannot be entered or valued (deleted or closed account, foreign currency without a
 * rate) are left out.
 */
export function scheduledEffects(
  input: ReportInput,
  sched: ScheduledForecastInput,
  currentMonth: string,
  horizon: Horizon,
): { byPoint: number[]; incomeEq: number; spendingEq: number } {
  // Decision 17: a schedule on a deleted or closed account cannot be entered, so it is left out.
  const accounts = new Map(input.accounts.filter((a) => !a.deleted && !a.closed).map((a) => [a.id, a]));
  const ends = Array.from({ length: horizon }, (_, i) => monthEnd(addMonths(currentMonth, i + 1)));
  const perPoint = new Array<number>(horizon).fill(0);
  let incomeEq = 0;
  let spendingEq = 0;
  for (const s of sched.schedules) {
    if (s.deleted || s.nextDate === null) continue;
    const account = accounts.get(s.accountId);
    const peer = s.transferAccountId === null ? null : accounts.get(s.transferAccountId);
    if (!account || peer === undefined) continue;
    const rate = effectiveRate(account.currency, input.rates);
    if (rate === null) continue;
    const iqd = toIqd(s.amount, account.currency, rate);
    const fromWallet = !isLiability(account);
    let effect = 0;
    if (peer === null) {
      if (fromWallet) {
        effect = iqd;
        if (iqd > 0) incomeEq += monthlyEquivalent(iqd, s.rule);
        else spendingEq += monthlyEquivalent(-iqd, s.rule);
      }
    } else if (fromWallet && isLiability(peer)) {
      effect = -Math.abs(iqd);
      spendingEq += monthlyEquivalent(Math.abs(iqd), s.rule);
    } else if (!fromWallet && !isLiability(peer)) {
      effect = Math.abs(iqd);
    }
    if (effect === 0) continue;
    for (const o of occurrencesBetween(s, shiftDays(sched.today, 1), ends[horizon - 1])) {
      perPoint[ends.findIndex((end) => o.date <= end)] += effect;
    }
  }

  let sum = 0;
  const byPoint = perPoint.map((v) => (sum += v));
  return { byPoint, incomeEq, spendingEq };
}

/**
 * Month-end wallets for the next `horizon` months at the recent pace: income − max(history spending,
 * targets). Net worth holds people owe you flat and pays each debt down at its own pace, never below 0.
 * With `scheduled`, the pace loses the monthly equivalent of scheduled income/spending (floor 0), each
 * point adds the real scheduled occurrences up to its month end, and the shown income/spending add the
 * equivalents back (Decision 18).
 */
export function forecast(
  input: ReportInput,
  currentMonth: string,
  horizon: Horizon,
  scheduled?: ScheduledForecastInput,
): Forecast {
  const months = paceMonths(input, currentMonth);
  if (months.length === 0) return { kind: 'needsHistory' };
  const k = months.length;

  const history = incomeVsSpending(input, addMonths(currentMonth, -1), k).months;
  const historyIncome = divRoundHalfAway(history.reduce((s, m) => s + m.income, 0), k);
  const historySpending = divRoundHalfAway(history.reduce((s, m) => s + m.spending, 0), k);
  const targets = targetsMonthlyNeed(input, currentMonth);
  const basis = targets > historySpending ? 'targets' : 'history';
  const effects = scheduled
    ? scheduledEffects(input, scheduled, currentMonth, horizon)
    : { byPoint: new Array<number>(horizon).fill(0), incomeEq: 0, spendingEq: 0 };
  const paceIncome = Math.max(historyIncome - effects.incomeEq, 0);
  const paceSpending = Math.max((basis === 'targets' ? targets : historySpending) - effects.spendingEq, 0);
  const income = paceIncome + effects.incomeEq;
  const spending = paceSpending + effects.spendingEq;
  const net = income - spending;

  const picture = moneyPicture(input, currentMonth);
  const debts = debtLinesOver(input, months);
  const points: ForecastPoint[] = [];
  for (let n = 1; n <= horizon; n++) {
    const wallets = picture.walletsTotal + n * (paceIncome - paceSpending) + effects.byPoint[n - 1];
    const owing = debts.reduce((s, d) => s + Math.max(d.owedIqd - n * d.paymentIqd, 0), 0);
    points.push({ month: addMonths(currentMonth, n), wallets, netWorth: wallets + picture.peopleOweYou - owing });
  }

  let outlook: DebtOutlook | null = null;
  if (net > 0 && debts.length > 0) {
    if (debts.some((d) => d.paymentIqd <= 0)) outlook = { kind: 'someUnpaid' };
    else {
      const last = Math.max(...debts.map((d) => Math.ceil(d.owedIqd / d.paymentIqd)));
      outlook = { kind: 'paidOffBy', month: addMonths(currentMonth, last) };
    }
  }

  return {
    kind: 'ready',
    monthsUsed: k,
    income,
    spending,
    basis,
    net,
    points,
    runOutMonth: points.find((p) => p.wallets < 0)?.month ?? null,
    debts: outlook,
    scheduled: effects.incomeEq !== 0 || effects.spendingEq !== 0 || effects.byPoint.some((v) => v !== 0),
  };
}
