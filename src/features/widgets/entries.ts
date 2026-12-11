import type { Repository } from '../../data/repository';
import type { Services } from '../../data/services';
import type { Account, Category, Transaction } from '../../domain/types';
import { moneyLabel } from '../accounts/balances';

export type WidgetEntryKind = 'expense' | 'income' | 'transfer' | 'lent' | 'repaid' | 'borrowed' | 'paidBack';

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

export type EntryDeps = { repo: Repository; services: Services; budgetId: string };

const LENT_PREFIX = 'Lent to ';

class Rejected extends Error {}
const reject = (message: string): never => {
  throw new Rejected(message);
};

async function openAccount(repo: Repository, id: string | undefined): Promise<Account> {
  const a = id ? await repo.get<Account>('accounts', id) : null;
  return a && !a.closed ? a : reject('Account not found');
}

async function category(repo: Repository, id: string | undefined): Promise<Category> {
  return (id ? await repo.get<Category>('categories', id) : null) ?? reject('Category not found');
}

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

/** Writes the entry through the services. Throws Rejected for invalid entries, or the services' error. */
async function write({ repo, services }: EntryDeps, e: WidgetEntry): Promise<Transaction> {
  if (!Number.isSafeInteger(e.amount) || e.amount <= 0) reject('Amount must be more than 0');
  const { clientId: id, amount, date } = e;
  switch (e.kind) {
    case 'expense':
    case 'income': {
      await openAccount(repo, e.accountId);
      if (e.categoryId) await category(repo, e.categoryId);
      return services.addTransaction({ id, accountId: e.accountId, amount: e.kind === 'expense' ? -amount : amount, categoryId: e.categoryId, date });
    }
    case 'lent':
    case 'repaid': {
      await openAccount(repo, e.accountId);
      await category(repo, e.personId);
      return services.addTransaction({ id, accountId: e.accountId, amount: e.kind === 'lent' ? -amount : amount, categoryId: e.personId, date });
    }
    case 'transfer': {
      const from = await openAccount(repo, e.accountId);
      const to = await openAccount(repo, e.toAccountId);
      if (from.id === to.id) reject('Pick two different accounts');
      if (e.categoryId) await category(repo, e.categoryId);
      return (await services.addTransfer({ id, fromAccountId: from.id, toAccountId: to.id, amount, categoryId: e.categoryId, date }))[0];
    }
    case 'borrowed': {
      await openAccount(repo, e.accountId);
      await openAccount(repo, e.personId);
      const categoryId = e.categoryId ?? (await repo.list<Category>('categories', { systemKey: 'rta' }))[0]?.id;
      await category(repo, categoryId);
      return (await services.addTransfer({ id, fromAccountId: e.personId!, toAccountId: e.accountId, amount, categoryId, date }))[0];
    }
    case 'paidBack': {
      if (!e.categoryId) reject('Pick a category');
      await openAccount(repo, e.accountId);
      await openAccount(repo, e.personId);
      await category(repo, e.categoryId);
      return (await services.addTransfer({ id, fromAccountId: e.accountId, toAccountId: e.personId!, amount, categoryId: e.categoryId, date }))[0];
    }
    default:
      return reject('Unknown entry');
  }
}

/** Applies one widget entry. Idempotent by clientId: a transaction that already exists is not written again. */
export async function applyWidgetEntry(deps: EntryDeps, e: WidgetEntry): Promise<EntryResult> {
  try {
    if (e.budgetId !== deps.budgetId) reject('Different budget');
    const existing = await deps.repo.get<Transaction>('transactions', e.clientId);
    const row = existing ?? (await write(deps, e));
    return { clientId: e.clientId, ok: true, label: await labelFor(deps.repo, row) };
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
