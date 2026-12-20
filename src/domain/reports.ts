import { computeBudget, forEachBudgetLine, type BudgetInput, type BudgetLine, type MonthView } from './budget';
import { defaultLook } from './categoryLooks';
import type { CurrencyCode } from './currency';
import { toIqd } from './money';
import { effectiveRate } from './rates';
import { MONEY_OWED_GROUP } from './starterCategories';
import type { Account, Category, CategoryGroup, Payee, RateEntry, Transaction } from './types';

export type ReportInput = BudgetInput & { groups: CategoryGroup[]; rates: RateEntry[] };

// ---------- Months and periods ----------

export type Period = 'this_month' | 'last_month' | '3m' | '6m' | '12m';

export const PERIODS: { key: Period; label: string }[] = [
  { key: 'this_month', label: 'This month' },
  { key: 'last_month', label: 'Last month' },
  { key: '3m', label: '3 months' },
  { key: '6m', label: '6 months' },
  { key: '12m', label: '12 months' },
];

const monthOf = (date: string) => date.slice(0, 7);
const monthIndex = (m: string) => Number(m.slice(0, 4)) * 12 + Number(m.slice(5, 7)) - 1;

/** `YYYY-MM` shifted by `n` months (negative goes back). */
export function addMonths(month: string, n: number): string {
  const i = monthIndex(month) + n;
  const y = Math.floor(i / 12);
  return `${y}-${String(i - y * 12 + 1).padStart(2, '0')}`;
}

/** The last `n` months ending at `end`, oldest first. */
const monthsEnding = (end: string, n: number) => Array.from({ length: Math.max(n, 0) }, (_, i) => addMonths(end, i - n + 1));

export function periodRange(period: Period, currentMonth: string): { from: string; to: string } {
  switch (period) {
    case 'this_month':
      return { from: currentMonth, to: currentMonth };
    case 'last_month': {
      const last = addMonths(currentMonth, -1);
      return { from: last, to: last };
    }
    case '3m':
      return { from: addMonths(currentMonth, -2), to: currentMonth };
    case '6m':
      return { from: addMonths(currentMonth, -5), to: currentMonth };
    case '12m':
      return { from: addMonths(currentMonth, -11), to: currentMonth };
  }
}

// ---------- Shared lookups ----------

/** Categories the budget gives rows to (as computeBudget: live, not Ready to Assign / FX rate change). */
const isRowCategory = (c: Category) => !c.deleted && c.systemKey !== 'rta' && c.systemKey !== 'fx_rate_change';

const moneyOwedGroupId = (input: ReportInput) =>
  input.groups.find((g) => !g.deleted && g.name === MONEY_OWED_GROUP)?.id ?? null;

const isLiability = (a: Account) => a.type === 'liability';

const byOrder = (a: { sort: number; id: string }, b: { sort: number; id: string }) =>
  a.sort - b.sort || (a.id < b.id ? -1 : a.id > b.id ? 1 : 0);

/** Group facts for a category; a category whose group is missing still counts (keeps the totals whole). */
function groupInfo(input: ReportInput) {
  const groups = new Map(input.groups.map((g) => [g.id, g]));
  return (groupId: string) => {
    const g = groups.get(groupId);
    return { name: g?.name ?? '', sort: g?.sort ?? Number.MAX_SAFE_INTEGER };
  };
}

/** The first month computeBudget has anything in: a budget line or an assignment to a row category. */
export function firstBudgetMonth(input: ReportInput): string | null {
  let first: string | null = null;
  const touch = (m: string) => {
    if (first === null || m < first) first = m;
  };
  forEachBudgetLine(input, (l) => touch(monthOf(l.date)));
  const rows = new Set(input.categories.filter(isRowCategory).map((c) => c.id));
  for (const a of input.assignments) if (!a.deleted && rows.has(a.categoryId)) touch(a.month);
  return first;
}

// ---------- Where's my money ----------

export type WalletLine = {
  accountId: string;
  name: string;
  currency: CurrencyCode;
  /** Native minor units, rows dated ≤ the month's end. */
  balance: number;
  /** Booked IQD (Σ stored amountIqd), rows dated ≤ the month's end. */
  iqd: number;
};

/** On-budget accounts (open and closed, as the Accounts total) at the end of `month`, in `sort` order. */
export function walletLines(input: ReportInput, month: string): WalletLine[] {
  const sums = new Map<string, { balance: number; iqd: number }>();
  for (const t of input.transactions) {
    if (t.deleted || monthOf(t.date) > month) continue;
    const s = sums.get(t.accountId) ?? { balance: 0, iqd: 0 };
    s.balance += t.amount;
    s.iqd += t.amountIqd;
    sums.set(t.accountId, s);
  }
  return input.accounts
    .filter((a) => !a.deleted && !isLiability(a))
    .sort(byOrder)
    .flatMap((a) => {
      const { balance, iqd } = sums.get(a.id) ?? { balance: 0, iqd: 0 };
      if (a.closed && balance === 0 && iqd === 0) return [];
      return [{ accountId: a.id, name: a.name, currency: a.currency, balance, iqd }];
    });
}

export type JobCategory = {
  categoryId: string;
  name: string;
  icon: string | null;
  color: string | null;
  groupName: string;
  amount: number;
};
export type JobGroup = { groupId: string; name: string; amount: number; categories: JobCategory[] };

/**
 * Money given a job at `month`: per row category (hidden and Money owed included) its Available plus
 * everything assigned to later months. Groups and categories in `sort` order; zero categories and empty
 * groups left out. Before the budget's first month computeBudget shows an empty month (RTA 0), so nothing
 * has a job yet there either.
 */
export function givenAJob(input: ReportInput, view: MonthView, month: string): JobGroup[] {
  const first = firstBudgetMonth(input);
  if (first === null || month < first) return [];
  const cats = input.categories.filter(isRowCategory);
  const rowIds = new Set(cats.map((c) => c.id));
  const after = new Map<string, number>();
  for (const a of input.assignments)
    if (!a.deleted && rowIds.has(a.categoryId) && a.month > month) after.set(a.categoryId, (after.get(a.categoryId) ?? 0) + a.amountIqd);

  const groupOf = groupInfo(input);
  const groups = new Map<string, JobGroup & { sort: number }>();
  for (const c of [...cats].sort(byOrder)) {
    const amount = (view.rows[c.id]?.available ?? 0) + (after.get(c.id) ?? 0);
    if (amount === 0) continue;
    const g = groupOf(c.groupId);
    let group = groups.get(c.groupId);
    if (!group) groups.set(c.groupId, (group = { groupId: c.groupId, name: g.name, sort: g.sort, amount: 0, categories: [] }));
    group.amount += amount;
    group.categories.push({ categoryId: c.id, name: c.name, icon: c.icon, color: c.color, groupName: g.name, amount });
  }
  return [...groups.values()]
    .sort((a, b) => a.sort - b.sort || (a.groupId < b.groupId ? -1 : 1))
    .map(({ sort: _sort, ...g }) => g);
}

/** What people still owe you: Σ −lifetime activity over Money owed categories (signed; negative = you owe them). */
export function peopleOweYou(input: ReportInput, view: MonthView): number {
  const owed = moneyOwedGroupId(input);
  if (owed === null) return 0;
  let total = 0;
  for (const c of input.categories) if (!c.deleted && c.groupId === owed) total -= view.lifetimeActivity?.[c.id] ?? 0;
  return total;
}

/** What you owe on "I owe" accounts, valued like the Accounts total (current rate; booked IQD without one). */
export function youOwe(input: ReportInput): number {
  const liabilities = new Map(input.accounts.filter((a) => !a.deleted && isLiability(a)).map((a) => [a.id, a]));
  const sums = new Map<string, { balance: number; iqd: number }>();
  for (const t of input.transactions) {
    if (t.deleted || !liabilities.has(t.accountId)) continue;
    const s = sums.get(t.accountId) ?? { balance: 0, iqd: 0 };
    s.balance += t.amount;
    s.iqd += t.amountIqd;
    sums.set(t.accountId, s);
  }
  let total = 0;
  for (const [id, s] of sums) {
    const { currency } = liabilities.get(id)!;
    const rate = effectiveRate(currency, input.rates);
    total -= rate === null ? s.iqd : toIqd(s.balance, currency, rate);
  }
  return total;
}

export type LendingPerson = { categoryId: string; name: string; amount: number };
/** The Money owed group's Available (+ later assignments): money lent or repaid that is still on its way. */
export type Lending = { amount: number; people: LendingPerson[] };

export type MoneyPicture = {
  month: string;
  wallets: WalletLine[];
  walletsTotal: number;
  /** Category groups with money in them, Money owed left out (it is `lending`). */
  jobGroups: JobGroup[];
  /** Σ jobGroups: the "In categories" line. */
  inCategories: number;
  /** The "Lending in progress" line (Money owed group). */
  lending: Lending;
  /** inCategories + lending.amount. */
  givenAJob: number;
  readyToAssign: number;
  /** Lifetime figures (today's), not as of `month`: the sheet shows net worth only for the current month. */
  peopleOweYou: number;
  youOwe: number;
  netWorth: number;
};

const LENT_PREFIX = 'Lent to ';

/**
 * Wallets − in categories − lending in progress = Ready to Assign, exactly;
 * net worth = wallets + people owe you − you owe.
 */
export function moneyPicture(input: ReportInput, month: string): MoneyPicture {
  const view = computeBudget(input, month);
  const wallets = walletLines(input, month);
  const walletsTotal = wallets.reduce((s, w) => s + w.iqd, 0);
  const owedId = moneyOwedGroupId(input);
  const allGroups = givenAJob(input, view, month);
  const jobGroups = allGroups.filter((g) => g.groupId !== owedId);
  const owedGroup = allGroups.find((g) => g.groupId === owedId);
  const lending: Lending = {
    amount: owedGroup?.amount ?? 0,
    people: (owedGroup?.categories ?? []).map((c) => ({
      categoryId: c.categoryId,
      name: c.name.startsWith(LENT_PREFIX) ? c.name.slice(LENT_PREFIX.length) : c.name,
      amount: c.amount,
    })),
  };
  const inCategories = jobGroups.reduce((s, g) => s + g.amount, 0);
  const owedToYou = peopleOweYou(input, view);
  const owing = youOwe(input);
  return {
    month,
    wallets,
    walletsTotal,
    jobGroups,
    inCategories,
    lending,
    givenAJob: inCategories + lending.amount,
    readyToAssign: view.readyToAssign,
    peopleOweYou: owedToYou,
    youOwe: owing,
    netWorth: walletsTotal + owedToYou - owing,
  };
}

/** Month-end net worth for the last `n` months (oldest first), from stored amountIqd (history not revalued). */
export function netWorthSeries(input: ReportInput, endMonth: string, n: number): { month: string; value: number }[] {
  const live = new Set(input.accounts.filter((a) => !a.deleted).map((a) => a.id));
  const delta = new Map<string, number>();
  const bump = (m: string, v: number) => delta.set(m, (delta.get(m) ?? 0) + v);
  for (const t of input.transactions) if (!t.deleted && live.has(t.accountId)) bump(monthOf(t.date), t.amountIqd);
  const owed = moneyOwedGroupId(input);
  const owedCats = new Set(input.categories.filter((c) => !c.deleted && c.groupId === owed).map((c) => c.id));
  forEachBudgetLine(input, (l) => {
    if (l.categoryId !== null && owedCats.has(l.categoryId)) bump(monthOf(l.date), -l.amountIqd);
  });
  return monthsEnding(endMonth, n).map((month) => {
    let value = 0;
    for (const [m, v] of delta) if (m <= month) value += v;
    return { month, value };
  });
}

// ---------- Spending ----------

export type SpendingCategory = {
  categoryId: string;
  name: string;
  icon: string | null;
  color: string;
  groupName: string;
  amount: number;
};
export type SpendingGroup = { groupId: string; name: string; color: string; amount: number; categories: SpendingCategory[] };

const SPENDING_KINDS = new Set<Transaction['kind']>(['normal', 'adjustment', 'transfer']);

/** Lines that count as spending: a row category outside Money owed; normal (incl. split subs), adjustment or liability transfer. */
function spendingLineFilter(input: ReportInput) {
  const owed = moneyOwedGroupId(input);
  const cats = new Set(input.categories.filter((c) => isRowCategory(c) && c.groupId !== owed).map((c) => c.id));
  return (l: BudgetLine) => l.categoryId !== null && cats.has(l.categoryId) && SPENDING_KINDS.has(l.kind);
}

/** Spending in months `from`..`to` by group and category, largest first; refunds net; nets ≤ 0 left out. */
export function spendingReport(input: ReportInput, from: string, to: string): { total: number; groups: SpendingGroup[] } {
  const counts = spendingLineFilter(input);
  const sums = new Map<string, number>();
  forEachBudgetLine(input, (l) => {
    const m = monthOf(l.date);
    if (m < from || m > to || !counts(l)) return;
    sums.set(l.categoryId!, (sums.get(l.categoryId!) ?? 0) + l.amountIqd);
  });

  const groupOf = groupInfo(input);
  const colorOf = (c: Category) => c.color ?? defaultLook(c.name, groupOf(c.groupId).name).color;
  const live = input.categories.filter((c) => !c.deleted).sort(byOrder);
  const groups = new Map<string, SpendingGroup & { sort: number }>();
  for (const c of live) {
    const amount = 0 - (sums.get(c.id) ?? 0);
    if (amount <= 0) continue;
    const g = groupOf(c.groupId);
    let group = groups.get(c.groupId);
    if (!group) {
      const firstCat = live.find((x) => x.groupId === c.groupId)!;
      groups.set(c.groupId, (group = { groupId: c.groupId, name: g.name, color: colorOf(firstCat), sort: g.sort, amount: 0, categories: [] }));
    }
    group.amount += amount;
    group.categories.push({ categoryId: c.id, name: c.name, icon: c.icon, color: colorOf(c), groupName: g.name, amount });
  }
  // Categories arrive in `sort` order, so a stable sort by amount keeps `sort` as the tie-break.
  const out = [...groups.values()]
    .sort((a, b) => b.amount - a.amount || a.sort - b.sort || (a.groupId < b.groupId ? -1 : 1))
    .map(({ sort: _sort, ...g }) => ({ ...g, categories: g.categories.sort((a, b) => b.amount - a.amount) }));
  return { total: out.reduce((s, g) => s + g.amount, 0), groups: out };
}

// ---------- Spending by payee ----------

export type PayeeSpending = { payeeId: string; name: string; amount: number };

/**
 * Spending in months `from`..`to` by the parent transaction's payee (same lines as `spendingReport`):
 * the top `limit` payees, largest first (ties by name); refunds net, nets <= 0 left out. Lines with no
 * payee (or a payee that no longer exists) sum into `noPayee`.
 */
export function spendingByPayee(
  input: ReportInput,
  payees: Payee[],
  from: string,
  to: string,
  limit = 10,
): { payees: PayeeSpending[]; noPayee: number } {
  const counts = spendingLineFilter(input);
  const names = new Map(payees.map((p) => [p.id, p.name]));
  const sums = new Map<string, number>();
  let none = 0;
  forEachBudgetLine(input, (l) => {
    const m = monthOf(l.date);
    if (m < from || m > to || !counts(l)) return;
    if (l.payeeId !== null && names.has(l.payeeId)) sums.set(l.payeeId, (sums.get(l.payeeId) ?? 0) + l.amountIqd);
    else none += l.amountIqd;
  });
  const list: PayeeSpending[] = [];
  for (const [payeeId, sum] of sums) if (sum < 0) list.push({ payeeId, name: names.get(payeeId)!, amount: -sum });
  list.sort((a, b) => b.amount - a.amount || (a.name < b.name ? -1 : a.name > b.name ? 1 : 0));
  return { payees: list.slice(0, limit), noPayee: Math.max(0, -none) };
}

// ---------- Income vs spending ----------

export type IncomeSpendingMonth = { month: string; income: number; spending: number };

/**
 * Income (normal lines to Ready to Assign, split subs included) and spending for the last `n` months.
 * Averages divide by the months in the window from the budget's first active month (at least 1).
 */
export function incomeVsSpending(
  input: ReportInput,
  endMonth: string,
  n: number,
): { months: IncomeSpendingMonth[]; avgIncome: number; avgSpending: number; difference: number } {
  const rta = new Set(input.categories.filter((c) => !c.deleted && c.systemKey === 'rta').map((c) => c.id));
  const income = new Map<string, number>();
  forEachBudgetLine(input, (l) => {
    if (l.kind === 'normal' && l.categoryId !== null && rta.has(l.categoryId))
      income.set(monthOf(l.date), (income.get(monthOf(l.date)) ?? 0) + l.amountIqd);
  });
  const months = monthsEnding(endMonth, n).map((month) => ({
    month,
    income: income.get(month) ?? 0,
    spending: spendingReport(input, month, month).total,
  }));

  const first = firstBudgetMonth(input);
  const start = months.length > 0 ? months[0].month : endMonth;
  const from = first !== null && first > start ? first : start;
  const count = Math.max(1, monthIndex(endMonth) - monthIndex(from) + 1);
  const avgIncome = Math.round(months.reduce((s, m) => s + m.income, 0) / count);
  const avgSpending = Math.round(months.reduce((s, m) => s + m.spending, 0) / count);
  return { months, avgIncome, avgSpending, difference: avgIncome - avgSpending };
}

// ---------- Age of Money ----------

const dayNumber = (date: string) =>
  Date.UTC(Number(date.slice(0, 4)), Number(date.slice(5, 7)) - 1, Number(date.slice(8, 10))) / 86_400_000;

/**
 * How many days money sits before it is spent: inflows queue up oldest first, each outflow takes from the
 * front; its age is the IQD-weighted mean wait of what it took. The mean of the last 10 outflow ages,
 * rounded; null with fewer than 10. Transfers between on-budget accounts and revaluations don't count.
 */
export function ageOfMoney(input: ReportInput, today: string): number | null {
  const liabilities = new Set(input.accounts.filter(isLiability).map((a) => a.id));
  const rows = input.transactions
    .filter(
      (t) =>
        !t.deleted &&
        !liabilities.has(t.accountId) &&
        t.date <= today &&
        t.kind !== 'revaluation' &&
        (t.kind !== 'transfer' || (t.transferAccountId !== null && liabilities.has(t.transferAccountId))),
    )
    .sort(
      (a, b) =>
        a.date.localeCompare(b.date) || (a.time ?? '').localeCompare(b.time ?? '') || (a.id < b.id ? -1 : a.id > b.id ? 1 : 0),
    );

  const queue: { day: number; left: number }[] = [];
  let head = 0;
  const ages: number[] = [];
  for (const t of rows) {
    const day = dayNumber(t.date);
    if (t.amountIqd > 0) queue.push({ day, left: t.amountIqd });
    else if (t.amountIqd < 0) {
      let need = -t.amountIqd;
      let matched = 0;
      let weighted = 0;
      while (need > 0 && head < queue.length) {
        const front = queue[head];
        const take = Math.min(front.left, need);
        weighted += take * (day - front.day);
        matched += take;
        front.left -= take;
        need -= take;
        if (front.left === 0) head++;
      }
      if (matched > 0) ages.push(weighted / matched);
    }
  }
  if (ages.length < 10) return null;
  const last = ages.slice(-10);
  return Math.round(last.reduce((s, a) => s + a, 0) / last.length);
}
