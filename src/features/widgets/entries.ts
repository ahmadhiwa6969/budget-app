import type { Repository } from '../../data/repository';
import { makeRateFor } from '../../data/serviceUtils';
import type { Services } from '../../data/services';
import type { CurrencyCode } from '../../domain/currency';
import { fromIqd, toIqd } from '../../domain/money';
import type { Account, Category, Transaction } from '../../domain/types';
import { moneyLabel } from '../accounts/balances';
import { existingCategory, LENT_PREFIX, type LoanKind, openAccount, writeLoan } from '../transactions/loan';

export type WidgetEntryKind = 'expense' | 'income' | 'transfer' | LoanKind;

/** One save queued by a home-screen widget. clientId is a UUIDv7 and becomes the transaction id. */
export type WidgetEntry = {
  clientId: string;
  budgetId: string; // budget the widget snapshot belonged to
  kind: WidgetEntryKind;
  amount: number; // > 0, minor units of accountId's currency (personId's for 'borrowed')
  accountId: string; // the user's account (from-account for 'transfer')
  toAccountId?: string; // 'transfer' only
  categoryId?: string; // expense/income/transfer-with-liability/borrowed/paidBack
  personId?: string; // lent/repaid: "Lent to X" category id; borrowed/paidBack: liability account id
  date: string; // YYYY-MM-DD
};

export type EntryResult = { clientId: string; ok: true; label: string } | { clientId: string; ok: false; error: string };

/** getRate must be the one the services were created with (the stored rates). */
export type EntryDeps = { repo: Repository; services: Services; budgetId: string; getRate: (c: CurrencyCode) => number };

const reject = (message: string): never => {
  throw new Error(message);
};

/** "<amount> · <category>" for a plain row, "<amount> · <from> → <to>" for a transfer's from-side row. */
async function labelFor(repo: Repository, row: Transaction): Promise<string> {
  const account = await repo.get<Account>('accounts', row.accountId);
  const amount = account ? moneyLabel(Math.abs(row.amount), account.currency) : String(Math.abs(row.amount));
  if (row.kind === 'transfer') {
    const to = row.transferAccountId ? await repo.get<Account>('accounts', row.transferAccountId) : null;
    return `${amount} · ${account?.name ?? 'Account'} → ${to?.name ?? 'Account'}`;
  }
  const c = row.categoryId ? await repo.get<Category>('categories', row.categoryId) : null;
  if (!c) return amount;
  return `${amount} · ${c.name.startsWith(LENT_PREFIX) ? c.name.slice(LENT_PREFIX.length) : c.name}`;
}

/** Just the amount ("IQD 25,000"), for when the full label cannot be built. */
async function fallbackLabel(repo: Repository, row: Transaction): Promise<string> {
  try {
    const account = await repo.get<Account>('accounts', row.accountId);
    if (account) return moneyLabel(Math.abs(row.amount), account.currency);
  } catch {
    // fall through
  }
  return 'Transaction';
}

/** What a cross-currency transfer receives: sent -> IQD at the from rate -> receiving currency. */
function converted(getRate: EntryDeps['getRate'], from: Account, to: Account, amount: number): number {
  const rateFor = makeRateFor(getRate);
  const iqd = toIqd(amount, from.currency, rateFor(from.currency));
  const receivedAmount = fromIqd(iqd, to.currency, rateFor(to.currency));
  return receivedAmount > 0 ? receivedAmount : reject('Amount too small to convert');
}

/** Writes the entry through the services. Throws for invalid entries, or the services' error. */
async function write({ repo, services, getRate }: EntryDeps, e: WidgetEntry): Promise<Transaction> {
  if (!Number.isSafeInteger(e.amount) || e.amount <= 0) reject('Amount must be more than 0');
  const { clientId: id, amount, date } = e;
  switch (e.kind) {
    case 'expense':
    case 'income': {
      await openAccount(repo, e.accountId);
      if (e.categoryId) await existingCategory(repo, e.categoryId);
      return services.addTransaction({ id, accountId: e.accountId, amount: e.kind === 'expense' ? -amount : amount, categoryId: e.categoryId, date });
    }
    case 'transfer': {
      const from = await openAccount(repo, e.accountId);
      const to = await openAccount(repo, e.toAccountId);
      if (from.id === to.id) reject('Pick two different accounts');
      if (e.categoryId) await existingCategory(repo, e.categoryId);
      const receivedAmount = from.currency === to.currency ? undefined : converted(getRate, from, to, amount);
      return (await services.addTransfer({ id, fromAccountId: from.id, toAccountId: to.id, amount, receivedAmount, categoryId: e.categoryId, date }))[0];
    }
    case 'lent':
    case 'repaid':
    case 'borrowed':
    case 'paidBack':
      return writeLoan(repo, services, {
        id,
        kind: e.kind,
        amount,
        accountId: e.accountId,
        personId: e.personId,
        categoryId: e.categoryId,
        date,
        received: (from, to) => converted(getRate, from, to, amount),
      });
    default:
      return reject('Unknown entry');
  }
}

/** Applies one widget entry. Idempotent by clientId: a transaction that exists, or that was deleted since, is not written again. */
export async function applyWidgetEntry(deps: EntryDeps, e: WidgetEntry): Promise<EntryResult> {
  try {
    if (e.budgetId !== deps.budgetId) reject('Different budget');
    const existing = await deps.repo.getIncludingDeleted<Transaction>('transactions', e.clientId);
    const row = existing ?? (await write(deps, e));
    // The row is written: report ok whatever happens to the label, or a retry would save it twice.
    return { clientId: e.clientId, ok: true, label: await labelFor(deps.repo, row).catch(() => fallbackLabel(deps.repo, row)) };
  } catch (err) {
    return { clientId: e.clientId, ok: false, error: err instanceof Error ? err.message : String(err) };
  }
}

/** Applies the queue in order; never throws. One result per entry. */
export async function processPending(deps: EntryDeps, entries: WidgetEntry[]): Promise<EntryResult[]> {
  const results: EntryResult[] = [];
  for (const e of entries) results.push(await applyWidgetEntry(deps, e));
  return results;
}
