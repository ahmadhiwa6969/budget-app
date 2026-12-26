import { isLiability } from '../../domain/balances';
import { uncategorisedLines } from '../../domain/budget';
import type { CurrencyCode } from '../../domain/currency';
import { formatMoney } from '../../domain/money';
import type { Account, Category, Payee, Subtransaction, Transaction } from '../../domain/types';

export { accountTotals, iqdValue, isLiability, type Totals } from '../../domain/balances';

/** Native amount with the IQD code where a label is needed ("IQD 350,000", "$420.00"). */
export const moneyLabel = (minor: number, currency: CurrencyCode) =>
  formatMoney(minor, currency, { withCode: currency === 'IQD' });

/** "You owe 250,000": a liability's (negative) balance shown as the positive amount owed. */
export const owedLabel = (balance: number, currency: CurrencyCode) => `You owe ${formatMoney(-balance, currency)}`;

export type Ledger = {
  accounts: Account[];
  transactions: Transaction[];
  categories: Category[];
  payees: Payee[];
};

export type RegisterItem = {
  tx: Transaction;
  title: string;
  /** Category, "Split", "Transfer → X" or "Needs a category". */
  label: string;
  needsCategory: boolean;
  /** The row's own category (none for splits, transfers between on-budget accounts, uncategorised). */
  category: Pick<Category, 'name' | 'icon' | 'color'> | null;
  currency: CurrencyCode;
  accountName: string;
  /** Account balance after this row; null where it has no meaning (cross-account lists). */
  running: number | null;
};

const oldestFirst = (a: Transaction, b: Transaction) =>
  a.date.localeCompare(b.date) || (a.time ?? '').localeCompare(b.time ?? '') || (a.id < b.id ? -1 : a.id > b.id ? 1 : 0);

function describe(t: Transaction, ledger: Ledger, accounts: Map<string, Account>, categories: Map<string, Category>) {
  const account = accounts.get(t.accountId);
  const category = t.categoryId ? categories.get(t.categoryId) : undefined;
  const categoryName = category ? (category.systemKey === 'rta' ? 'Ready to Assign' : category.name) : null;
  let label: string;
  let needsCategory = false;
  if (t.kind === 'transfer') {
    const other = t.transferAccountId ? accounts.get(t.transferAccountId) : undefined;
    const transfer = `Transfer ${t.amount < 0 ? '→' : '←'} ${other?.name ?? 'another account'}`;
    // With exactly one "I owe" side, the on-budget side is categorised spending or income.
    const categorised = !!account && !!other && !isLiability(account) && isLiability(other);
    needsCategory = categorised && categoryName === null;
    label = categorised ? (categoryName ?? 'Needs a category') : transfer;
  } else if (t.kind === 'split') label = 'Split';
  else if (t.kind === 'normal') {
    needsCategory = categoryName === null;
    label = categoryName ?? 'Needs a category';
  } else label = categoryName ?? 'Adjustment';
  const payee = t.payeeId ? ledger.payees.find((p) => p.id === t.payeeId)?.name : undefined;
  const title = payee ?? t.name ?? label;
  const badge = category && label === categoryName ? { name: category.name, icon: category.icon, color: category.color } : null;
  return { label, needsCategory, category: badge, title, currency: account?.currency ?? 'IQD', accountName: account?.name ?? '' };
}

/**
 * Register rows, newest first. With `accountId`, rows of that account with their running balance;
 * otherwise the given rows across accounts (running null). Revaluation rows are hidden.
 */
export function registerItems(ledger: Ledger, opts: { accountId: string } | { rows: Transaction[] }): RegisterItem[] {
  const accounts = new Map(ledger.accounts.map((a) => [a.id, a]));
  const categories = new Map(ledger.categories.filter((c) => !c.deleted).map((c) => [c.id, c]));
  const source =
    'accountId' in opts ? ledger.transactions.filter((t) => t.accountId === opts.accountId) : opts.rows;
  const sorted = source.filter((t) => !t.deleted).sort(oldestFirst);
  let running = 0;
  const out: RegisterItem[] = [];
  for (const t of sorted) {
    running += t.amount;
    if (t.kind === 'revaluation') continue;
    out.push({ tx: t, ...describe(t, ledger, accounts, categories), running: 'accountId' in opts ? running : null });
  }
  return out.reverse();
}

/** `withoutCategoryIqd`: how much of the row needs a category, in dinars with its sign. */
export type NeedsCategoryItem = RegisterItem & { withoutCategoryIqd: number };

/**
 * Rows that need a category, exactly those that the budget counts so. A split is among them when a part's category was deleted, or when
 * its parts leave something out; its label then says how much.
 */
export function needsCategoryItems(ledger: Ledger & { subtransactions: Subtransaction[] }): NeedsCategoryItem[] {
  const sums = new Map<string, number>();
  for (const l of uncategorisedLines(ledger)) sums.set(l.transactionId, (sums.get(l.transactionId) ?? 0) + l.amountIqd);
  return registerItems(ledger, { rows: ledger.transactions.filter((t) => sums.has(t.id)) }).map((i) => {
    const withoutCategoryIqd = sums.get(i.tx.id)!;
    const isPart = i.tx.kind === 'split' && withoutCategoryIqd !== 0;
    const label = isPart ? `${moneyLabel(Math.abs(withoutCategoryIqd), 'IQD')} needs a category` : 'Needs a category';
    return { ...i, label, needsCategory: true, withoutCategoryIqd };
  });
}

/** Search by payee / name (title), category label, or amount (formatted, or its digits). */
export function matchesSearch(item: RegisterItem, query: string): boolean {
  const q = query.trim().toLowerCase();
  if (q === '') return true;
  if (item.title.toLowerCase().includes(q) || item.label.toLowerCase().includes(q)) return true;
  if (item.tx.name?.toLowerCase().includes(q)) return true;
  if (formatMoney(item.tx.amount, item.currency).toLowerCase().includes(q)) return true;
  const digits = q.replace(/,/g, '');
  return /^\d+$/.test(digits) && String(Math.abs(item.tx.amount)).includes(digits);
}
