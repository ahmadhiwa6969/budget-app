import type { CurrencyCode } from '../domain/currency';
import { toIqd } from '../domain/money';
import {
  MONEY_OWED_GROUP,
  STARTER_CATEGORIES,
  SYSTEM_CATEGORIES,
  SYSTEM_GROUP,
} from '../domain/starterCategories';
import { assertDate, assertInt, assertRate, buildTransfer } from '../domain/transfers';
import type {
  Account,
  Assignment,
  Budget,
  Category,
  CategoryGroup,
  Payee,
  Subtransaction,
  Transaction,
  TransferShortcut,
} from '../domain/types';
import type { Repository, UpsertInput } from './repository';

export type AddTransactionInput = {
  accountId: string;
  date: string;
  time?: string | null;
  amount: number;
  payeeName?: string | null;
  categoryId?: string | null;
  name?: string | null;
  splits?: { categoryId: string; amount: number; name?: string | null }[];
  rateMilli?: number;
};

export type TransactionPatch = Partial<
  Pick<
    Transaction,
    'date' | 'time' | 'amount' | 'rateMilli' | 'payeeId' | 'categoryId' | 'name' | 'cleared' | 'approved' | 'flag'
  >
> & { force?: boolean };

export type AddTransferInput = {
  fromAccountId: string;
  toAccountId: string;
  amount: number;
  receivedAmount?: number;
  fee?: number;
  date: string;
  time?: string | null;
  name?: string | null;
};

export type CategoryInput = {
  groupId: string;
  name: string;
  icon?: string | null;
  color?: string | null;
  target?: Category['target'];
};
export type CategoryPatch = Partial<Pick<Category, 'groupId' | 'name' | 'icon' | 'color' | 'target' | 'hidden' | 'sort'>>;

export type CreateAccountInput = {
  name: string;
  type: Account['type'];
  currency: CurrencyCode;
  startingBalance: number;
};

const MONTH_RE = /^\d{4}-\d{2}$/;
const norm = (s: string) => s.trim().toLowerCase();

/** Today in the device's local time zone, YYYY-MM-DD. */
function today(): string {
  const d = new Date();
  const p = (n: number) => String(n).padStart(2, '0');
  return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())}`;
}

/** Strip sync metadata so a fetched row can be passed back to upsert. */
function editable<T extends { budgetId: string; updatedAt: string; deleted: boolean }>(row: T): UpsertInput<T> {
  const { budgetId: _b, updatedAt: _u, deleted: _d, ...rest } = row;
  return rest as unknown as UpsertInput<T>;
}

async function must<T>(repo: Repository, table: Parameters<Repository['get']>[0], id: string, what: string): Promise<T> {
  const row = await repo.get<T>(table, id);
  if (!row) throw new Error(`${what} not found: ${id}`);
  return row;
}

export function createServices(repo: Repository, getRate: (c: CurrencyCode) => number) {
  /** rateMilli for a currency (IQD is always 1000). Throws on a missing or non-positive rate. */
  function rateFor(currency: CurrencyCode): number {
    if (currency === 'IQD') return 1000;
    const r = getRate(currency);
    if (!r || !Number.isSafeInteger(r) || r <= 0) throw new Error(`No valid exchange rate for ${currency}: ${r}`);
    return r;
  }

  async function systemCategory(tx: Repository, key: NonNullable<Category['systemKey']>): Promise<Category> {
    const [c] = await tx.list<Category>('categories', { systemKey: key });
    if (!c) throw new Error(`System category "${key}" is missing (budget not seeded?)`);
    return c;
  }

  /** Find a payee by case-insensitive trimmed name, creating it if needed; learn a manual category. */
  async function resolvePayee(tx: Repository, name: string, categoryId: string | null): Promise<Payee> {
    const trimmed = name.trim();
    const existing = (await tx.list<Payee>('payees')).find((p) => norm(p.name) === norm(trimmed));
    if (existing) {
      if (categoryId && existing.defaultCategoryId !== categoryId)
        return tx.upsert<Payee>('payees', { ...editable(existing), defaultCategoryId: categoryId });
      return existing;
    }
    return tx.upsert<Payee>('payees', { name: trimmed, defaultCategoryId: categoryId });
  }

  async function learnPayee(tx: Repository, payeeId: string, categoryId: string): Promise<void> {
    const p = await tx.get<Payee>('payees', payeeId);
    if (p && p.defaultCategoryId !== categoryId)
      await tx.upsert<Payee>('payees', { ...editable(p), defaultCategoryId: categoryId });
  }

  async function nextSort(tx: Repository, table: 'categories' | 'category_groups' | 'accounts', where?: object) {
    const rows = await tx.list<{ sort: number }>(table, where as any);
    return rows.reduce((m, r) => Math.max(m, r.sort + 1), 0);
  }

  async function updateCategory(id: string, patch: CategoryPatch): Promise<Category> {
    return repo.transaction(async (tx) => {
      const c = await must<Category>(tx, 'categories', id, 'Category');
      return tx.upsert<Category>('categories', { ...editable(c), ...patch });
    });
  }

  /** Moves transactions, subtransactions, assignments (summed per month) and payee defaults, then deletes. */
  async function replaceCategory(sourceId: string, replacementId: string): Promise<void> {
    if (!replacementId || replacementId === sourceId)
      throw new Error('A different replacement category is required');
    await repo.transaction(async (tx) => {
      const source = await must<Category>(tx, 'categories', sourceId, 'Category');
      await must<Category>(tx, 'categories', replacementId, 'Replacement category');
      if (source.systemKey) throw new Error('Cannot delete a system category');
      for (const t of await tx.list<Transaction>('transactions', { categoryId: sourceId }))
        await tx.upsert<Transaction>('transactions', { ...editable(t), categoryId: replacementId });
      for (const s of await tx.list<Subtransaction>('subtransactions', { categoryId: sourceId }))
        await tx.upsert<Subtransaction>('subtransactions', { ...editable(s), categoryId: replacementId });
      for (const a of await tx.list<Assignment>('assignments', { categoryId: sourceId })) {
        const [dest] = await tx.list<Assignment>('assignments', { categoryId: replacementId, month: a.month });
        await tx.softDelete('assignments', a.id);
        await tx.upsert<Assignment>('assignments', {
          categoryId: replacementId,
          month: a.month,
          amountIqd: (dest?.amountIqd ?? 0) + a.amountIqd,
        });
      }
      for (const p of await tx.list<Payee>('payees', { defaultCategoryId: sourceId }))
        await tx.upsert<Payee>('payees', { ...editable(p), defaultCategoryId: replacementId });
      await tx.softDelete('categories', sourceId);
    });
  }

  return {
    async addTransaction(input: AddTransactionInput): Promise<Transaction> {
      assertDate(input.date);
      assertInt(input.amount, 'amount');
      return repo.transaction(async (tx) => {
        const account = await must<Account>(tx, 'accounts', input.accountId, 'Account');
        const rateMilli = input.rateMilli ?? rateFor(account.currency);
        assertRate(rateMilli);
        const amountIqd = toIqd(input.amount, account.currency, rateMilli);
        const splits = input.splits && input.splits.length > 0 ? input.splits : null;
        const categoryId = splits ? null : (input.categoryId ?? null);
        if (splits) {
          splits.forEach((s) => assertInt(s.amount, 'split amount'));
          const sum = splits.reduce((s, x) => s + x.amount, 0);
          if (sum !== input.amount) throw new Error(`Split amounts (${sum}) must equal the amount (${input.amount})`);
        }
        const payee = input.payeeName?.trim() ? await resolvePayee(tx, input.payeeName, categoryId) : null;
        const t = await tx.upsert<Transaction>('transactions', {
          accountId: account.id,
          date: input.date,
          time: input.time ?? null,
          amount: input.amount,
          amountIqd,
          rateMilli,
          payeeId: payee?.id ?? null,
          categoryId,
          name: input.name ?? null,
          kind: splits ? 'split' : 'normal',
          transferPeerId: null,
          transferAccountId: null,
          cleared: 'uncleared',
          approved: true,
          categorySource: 'manual',
          flag: null,
        });
        if (splits) {
          let rest = amountIqd;
          for (let i = 0; i < splits.length; i++) {
            const s = splits[i];
            const iqd = i === splits.length - 1 ? rest : toIqd(s.amount, account.currency, rateMilli);
            rest -= iqd;
            await tx.upsert<Subtransaction>('subtransactions', {
              transactionId: t.id,
              categoryId: s.categoryId,
              amount: s.amount,
              amountIqd: iqd,
              name: s.name ?? null,
            });
          }
        }
        return t;
      });
    },

    /** Recomputes amountIqd when amount or rate changes. Reconciled rows need `force: true`. */
    async updateTransaction(id: string, patch: TransactionPatch): Promise<Transaction> {
      const { force, ...changes } = patch;
      if (changes.date !== undefined) assertDate(changes.date);
      if (changes.amount !== undefined) assertInt(changes.amount, 'amount');
      if (changes.rateMilli !== undefined) assertRate(changes.rateMilli);
      return repo.transaction(async (tx) => {
        const t = await must<Transaction>(tx, 'transactions', id, 'Transaction');
        if (t.cleared === 'reconciled' && !force) throw new Error('Transaction is reconciled; pass force: true to edit');
        if (t.kind === 'split' && changes.amount !== undefined && changes.amount !== t.amount)
          throw new Error('Cannot change the amount of a split transaction; edit its splits');
        const next = { ...editable(t), ...changes };
        if (changes.amount !== undefined || changes.rateMilli !== undefined) {
          const account = await must<Account>(tx, 'accounts', t.accountId, 'Account');
          next.amountIqd = toIqd(next.amount, account.currency, next.rateMilli);
        }
        if (changes.categoryId !== undefined) {
          next.categorySource = 'manual';
          if (changes.categoryId && next.payeeId) await learnPayee(tx, next.payeeId, changes.categoryId);
        }
        return tx.upsert<Transaction>('transactions', next);
      });
    },

    /** Soft-deletes the row, its subtransactions, and its transfer peer. */
    async deleteTransaction(id: string): Promise<void> {
      await repo.transaction(async (tx) => {
        const t = await must<Transaction>(tx, 'transactions', id, 'Transaction');
        const ids = t.transferPeerId ? [t.id, t.transferPeerId] : [t.id];
        for (const tid of ids) {
          for (const s of await tx.list<Subtransaction>('subtransactions', { transactionId: tid }))
            await tx.softDelete('subtransactions', s.id);
          await tx.softDelete('transactions', tid);
        }
      });
    },

    async addTransfer(input: AddTransferInput): Promise<Transaction[]> {
      if (input.fromAccountId === input.toAccountId) throw new Error('Cannot transfer to the same account');
      return repo.transaction(async (tx) => {
        const from = await must<Account>(tx, 'accounts', input.fromAccountId, 'Account');
        const to = await must<Account>(tx, 'accounts', input.toAccountId, 'Account');
        const fees = await systemCategory(tx, 'bank_fees');
        const rows = buildTransfer({ ...input, from, to, feeCategoryId: fees.id, rateMilliFrom: rateFor(from.currency) });
        const saved: Transaction[] = [];
        for (const r of rows) saved.push(await tx.upsert<Transaction>('transactions', editable(r)));
        return saved;
      });
    },

    saveShortcut(input: UpsertInput<TransferShortcut>): Promise<TransferShortcut> {
      return repo.upsert<TransferShortcut>('transfer_shortcuts', input);
    },
    listShortcuts(): Promise<TransferShortcut[]> {
      return repo.list<TransferShortcut>('transfer_shortcuts');
    },

    /** Sets (replaces) the assigned value for a category in a month. */
    async assign(categoryId: string, month: string, amountIqd: number): Promise<Assignment> {
      if (!MONTH_RE.test(month)) throw new Error(`Invalid month "${month}" (expected YYYY-MM)`);
      assertInt(amountIqd, 'amount');
      return repo.upsert<Assignment>('assignments', { categoryId, month, amountIqd });
    },

    async moveMoney(fromCategoryId: string, toCategoryId: string, month: string, amountIqd: number): Promise<void> {
      if (!MONTH_RE.test(month)) throw new Error(`Invalid month "${month}" (expected YYYY-MM)`);
      assertInt(amountIqd, 'amount');
      if (fromCategoryId === toCategoryId) throw new Error('Cannot move money to the same category');
      await repo.transaction(async (tx) => {
        const current = async (categoryId: string) =>
          (await tx.list<Assignment>('assignments', { categoryId, month }))[0]?.amountIqd ?? 0;
        const fromValue = await current(fromCategoryId);
        const toValue = await current(toCategoryId);
        await tx.upsert<Assignment>('assignments', { categoryId: fromCategoryId, month, amountIqd: fromValue - amountIqd });
        await tx.upsert<Assignment>('assignments', { categoryId: toCategoryId, month, amountIqd: toValue + amountIqd });
      });
    },

    async createGroup(name: string): Promise<CategoryGroup> {
      return repo.transaction(async (tx) =>
        tx.upsert<CategoryGroup>('category_groups', { name: name.trim(), sort: await nextSort(tx, 'category_groups'), hidden: false }),
      );
    },

    async createCategory(input: CategoryInput): Promise<Category> {
      return repo.transaction(async (tx) => {
        await must<CategoryGroup>(tx, 'category_groups', input.groupId, 'Category group');
        return tx.upsert<Category>('categories', {
          groupId: input.groupId,
          name: input.name.trim(),
          sort: await nextSort(tx, 'categories', { groupId: input.groupId }),
          hidden: false,
          icon: input.icon ?? null,
          color: input.color ?? null,
          systemKey: null,
          target: input.target ?? null,
        });
      });
    },

    updateCategory,

    hideCategory(id: string, hidden = true): Promise<Category> {
      return updateCategory(id, { hidden });
    },

    /** Sets sort = position in `ids`. */
    async reorder(table: 'categories' | 'category_groups' | 'accounts', ids: string[]): Promise<void> {
      await repo.transaction(async (tx) => {
        for (let i = 0; i < ids.length; i++) {
          const row = await must<Category | CategoryGroup | Account>(tx, table, ids[i], 'Row');
          await tx.upsert<typeof row>(table, { ...editable(row), sort: i } as UpsertInput<typeof row>);
        }
      });
    },

    deleteCategory(id: string, replacementId: string): Promise<void> {
      return replaceCategory(id, replacementId);
    },

    mergeCategories(sourceId: string, targetId: string): Promise<void> {
      return replaceCategory(sourceId, targetId);
    },

    /** A non-zero starting balance becomes a cleared RTA adjustment named "Starting balance". */
    async createAccount(input: CreateAccountInput): Promise<Account> {
      assertInt(input.startingBalance, 'starting balance');
      return repo.transaction(async (tx) => {
        const rateMilli = input.startingBalance !== 0 ? rateFor(input.currency) : 0;
        const account = await tx.upsert<Account>('accounts', {
          name: input.name.trim(),
          type: input.type,
          currency: input.currency,
          closed: false,
          sort: await nextSort(tx, 'accounts'),
          icon: null,
        });
        if (input.startingBalance !== 0) {
          const rta = await systemCategory(tx, 'rta');
          await tx.upsert<Transaction>('transactions', {
            accountId: account.id,
            date: today(),
            time: null,
            amount: input.startingBalance,
            amountIqd: toIqd(input.startingBalance, input.currency, rateMilli),
            rateMilli,
            payeeId: null,
            categoryId: rta.id,
            name: 'Starting balance',
            kind: 'adjustment',
            transferPeerId: null,
            transferAccountId: null,
            cleared: 'cleared',
            approved: true,
            categorySource: 'manual',
            flag: null,
          });
        }
        return account;
      });
    },

    async closeAccount(id: string): Promise<Account> {
      return repo.transaction(async (tx) => {
        const a = await must<Account>(tx, 'accounts', id, 'Account');
        return tx.upsert<Account>('accounts', { ...editable(a), closed: true });
      });
    },

    async deleteAccount(id: string): Promise<void> {
      await repo.transaction(async (tx) => {
        await must<Account>(tx, 'accounts', id, 'Account');
        if ((await tx.list<Transaction>('transactions', { accountId: id })).length > 0)
          throw new Error('Account has transactions; close it instead');
        await tx.softDelete('accounts', id);
      });
    },

    /** Creates the budget, the selected starter categories, an empty "Money owed" group and the System group. */
    async seedBudget(name: string, selectedStarter: string[]): Promise<Budget> {
      const selected = new Set(selectedStarter);
      const known = new Set(STARTER_CATEGORIES.filter((g) => g.group !== SYSTEM_GROUP).flatMap((g) => g.categories));
      for (const n of selected) if (!known.has(n)) throw new Error(`Unknown starter category "${n}"`);
      return repo.transaction(async (tx) => {
        if ((await tx.list<Category>('categories', { systemKey: 'rta' })).length > 0)
          throw new Error('Budget is already seeded');
        const budget = await tx.upsert<Budget>('budgets', { name: name.trim(), baseCurrency: 'IQD' });
        let groupSort = 0;
        for (const g of STARTER_CATEGORIES) {
          const isSystem = g.group === SYSTEM_GROUP;
          const cats = isSystem ? g.categories : g.categories.filter((c) => selected.has(c));
          if (cats.length === 0 && g.group !== MONEY_OWED_GROUP) continue;
          const group = await tx.upsert<CategoryGroup>('category_groups', { name: g.group, sort: groupSort++, hidden: isSystem });
          for (let i = 0; i < cats.length; i++) {
            const sys = isSystem ? SYSTEM_CATEGORIES.find((s) => s.name === cats[i])! : null;
            await tx.upsert<Category>('categories', {
              groupId: group.id,
              name: cats[i],
              sort: i,
              hidden: sys?.hidden ?? false,
              icon: null,
              color: null,
              systemKey: sys?.systemKey ?? null,
              target: null,
            });
          }
        }
        return budget;
      });
    },
  };
}

export type Services = ReturnType<typeof createServices>;
