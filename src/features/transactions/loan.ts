import type { Repository } from '../../data/repository';
import type { Services } from '../../data/services';
import type { CurrencyCode } from '../../domain/currency';
import { MONEY_OWED_GROUP } from '../../domain/starterCategories';
import type { Account, Category, CategoryGroup, Transaction } from '../../domain/types';

// What the four Loan choices mean, shared by the Add screen's Loan tab and the home-screen widget
// (src/features/widgets), so both always write the same rows. No React in here: the widget saves headless.

export type LoanKind = 'lent' | 'repaid' | 'borrowed' | 'paidBack';

/** The choices in order. Same kinds and labels as LoanKind in the widget's core/WidgetState.kt. */
export const LOAN_KINDS: { kind: LoanKind; label: string }[] = [
  { kind: 'lent', label: 'Lent' },
  { kind: 'repaid', label: 'Got paid back' },
  { kind: 'borrowed', label: 'Borrowed' },
  { kind: 'paidBack', label: 'Paid back' },
];

/** Lent / Got paid back use a "Lent to …" category; Borrowed / Paid back an "I owe" account. */
export const owesMe = (kind: LoanKind) => kind === 'lent' || kind === 'repaid';

export const LENT_PREFIX = 'Lent to ';
/** The prefix as the user may have retyped it (a renamed "lent to Ali" is still a person). */
const LENT_RE = /^lent to\s+/i;

export type LoanInput = {
  /** Row id (the from-side one of a transfer); generated when omitted. */
  id?: string;
  /** Row id of the other side of a transfer; generated when omitted. */
  peerId?: string;
  kind: LoanKind;
  /** > 0, minor units of accountId's currency (personId's for 'borrowed'). */
  amount: number;
  /** The user's account. */
  accountId: string;
  /** lent / repaid: the "Lent to X" category; borrowed / paidBack: the "I owe" account. */
  personId?: string;
  /** paidBack: the spending category (required). borrowed: Ready to Assign when omitted. */
  categoryId?: string;
  date: string;
  time?: string | null;
  name?: string | null;
  /** lent / repaid on a foreign-currency account; the stored rate when omitted. */
  rateMilli?: number;
  /** What arrives when a borrowed / paidBack transfer's two accounts have different currencies. */
  received: (from: Account, to: Account, amount: number) => number;
};

export async function openAccount(repo: Repository, id: string | undefined): Promise<Account> {
  const a = id ? await repo.get<Account>('accounts', id) : null;
  if (!a || a.closed) throw new Error('Account not found');
  return a;
}

export async function existingCategory(repo: Repository, id: string | undefined): Promise<Category> {
  const c = id ? await repo.get<Category>('categories', id) : null;
  if (!c) throw new Error('Category not found');
  return c;
}

/** Writes one loan entry, and `also` in the same transaction; returns its row (the from-side one of a transfer). */
export async function writeLoan(repo: Repository, services: Services, e: LoanInput, also?: () => Promise<void>): Promise<Transaction> {
  const { id, peerId, amount, date, time, name } = e;
  if (owesMe(e.kind)) {
    await openAccount(repo, e.accountId);
    await existingCategory(repo, e.personId);
    return services.addTransaction({
      id,
      accountId: e.accountId,
      amount: e.kind === 'lent' ? -amount : amount,
      categoryId: e.personId,
      date,
      time,
      name,
      rateMilli: e.rateMilli,
    }, also);
  }
  const borrowed = e.kind === 'borrowed';
  if (!borrowed && !e.categoryId) throw new Error('Pick a category');
  const mine = await openAccount(repo, e.accountId);
  const person = await openAccount(repo, e.personId);
  const [from, to] = borrowed ? [person, mine] : [mine, person];
  const categoryId = e.categoryId ?? (await repo.list<Category>('categories', { systemKey: 'rta' }))[0]?.id;
  await existingCategory(repo, categoryId);
  const receivedAmount = from.currency === to.currency ? undefined : e.received(from, to, amount);
  const rows = await services.addTransfer({
    id,
    peerId,
    fromAccountId: from.id,
    toAccountId: to.id,
    amount,
    receivedAmount,
    categoryId,
    date,
    time,
    name,
  }, also);
  return rows[0];
}

export type LoanPerson = { id: string; name: string };

/** People who owe the user: the visible "Lent to …" categories of Money owed, in category order. */
export function lentPeople(categories: Category[], groups: CategoryGroup[]): LoanPerson[] {
  const sort = new Map(groups.filter((g) => g.name === MONEY_OWED_GROUP).map((g) => [g.id, g.sort]));
  return categories
    .filter((c) => !c.deleted && !c.hidden && sort.has(c.groupId) && LENT_RE.test(c.name))
    .sort((a, b) => sort.get(a.groupId)! - sort.get(b.groupId)! || a.sort - b.sort)
    .map((c) => ({ id: c.id, name: c.name.replace(LENT_RE, '') }));
}

/** People the user owes: the open "I owe" accounts, in account order. */
export const owePeople = (accounts: Account[]): LoanPerson[] =>
  accounts
    .filter((a) => !a.closed && a.type === 'liability')
    .sort((a, b) => a.sort - b.sort)
    .map((a) => ({ id: a.id, name: a.name }));

/**
 * "I owe" account id → category of its latest transfer with an on-budget account (that row carries the
 * category), when it is one of `live`. Paid back starts on it.
 */
export function lastCategoryByLiability(
  accounts: Account[],
  transactions: Transaction[],
  live: { has(categoryId: string): boolean },
): Record<string, string> {
  const liabilityIds = new Set(accounts.filter((a) => a.type === 'liability').map((a) => a.id));
  const onBudgetIds = new Set(accounts.filter((a) => a.type !== 'liability').map((a) => a.id));
  const latest = new Map<string, Transaction>();
  for (const t of transactions) {
    if (t.deleted || t.kind !== 'transfer' || !t.categoryId || !onBudgetIds.has(t.accountId)) continue;
    if (!t.transferAccountId || !liabilityIds.has(t.transferAccountId)) continue;
    const prev = latest.get(t.transferAccountId);
    if (!prev || `${t.date} ${t.time ?? ''} ${t.updatedAt}` > `${prev.date} ${prev.time ?? ''} ${prev.updatedAt}`)
      latest.set(t.transferAccountId, t);
  }
  const out: Record<string, string> = {};
  for (const [liabilityId, t] of latest) if (live.has(t.categoryId!)) out[liabilityId] = t.categoryId!;
  return out;
}

type PeopleRows = { accounts: Account[]; categories: Category[]; groups: CategoryGroup[] };

/** A typed name without the prefix its category gets anyway ("lent to Ali" → "Ali"). */
const personName = (kind: LoanKind, typed: string) => (owesMe(kind) ? typed.trim().replace(LENT_RE, '') : typed.trim());

/** Someone with this name (ignoring case) on the choice's side, hidden categories and closed accounts included. */
export function findPerson(kind: LoanKind, typed: string, rows: PeopleRows): Category | Account | undefined {
  const name = personName(kind, typed).toLowerCase();
  if (!name) return undefined;
  if (owesMe(kind)) {
    const owed = new Set(rows.groups.filter((g) => g.name === MONEY_OWED_GROUP).map((g) => g.id));
    const same = rows.categories.filter(
      (c) => owed.has(c.groupId) && LENT_RE.test(c.name) && personName(kind, c.name).toLowerCase() === name,
    );
    return same.find((c) => !c.hidden) ?? same[0];
  }
  const same = rows.accounts.filter((a) => a.type === 'liability' && a.name.trim().toLowerCase() === name);
  return same.find((a) => !a.closed) ?? same[0];
}

/**
 * The person's id for the choice, created when new: a "Lent to {name}" category in Money owed, or an
 * "I owe" account in `currency` that starts at 0. Someone already there is used instead (and shown again
 * when hidden or closed), never added twice. `id` is for a new one; generated when omitted.
 */
export async function addPerson(
  repo: Repository,
  services: Services,
  kind: LoanKind,
  typed: string,
  currency: CurrencyCode,
  id?: string,
): Promise<string> {
  const name = personName(kind, typed);
  if (!name) throw new Error('Name is required');
  const [accounts, categories, groups] = await Promise.all([
    repo.list<Account>('accounts'),
    repo.list<Category>('categories'),
    repo.list<CategoryGroup>('category_groups'),
  ]);
  const existing = findPerson(kind, name, { accounts, categories, groups });
  if (owesMe(kind)) {
    if (existing) {
      if ((existing as Category).hidden) await services.hideCategory(existing.id, false);
      return existing.id;
    }
    const group = groups.find((g) => g.name === MONEY_OWED_GROUP) ?? (await services.createGroup(MONEY_OWED_GROUP));
    return (await services.createCategory({ id, groupId: group.id, name: `${LENT_PREFIX}${name}` })).id;
  }
  if (existing) {
    if ((existing as Account).closed) await services.reopenAccount(existing.id);
    return existing.id;
  }
  return (await services.createAccount({ id, name, type: 'liability', currency, startingBalance: 0 })).id;
}
