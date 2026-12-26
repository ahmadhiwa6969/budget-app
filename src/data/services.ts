import { uuidv7 } from 'uuidv7';
import { billSettingKey, budgetSettingId } from '../domain/budgetSettings';
import type { CurrencyCode } from '../domain/currency';
import { toIqd } from '../domain/money';
import { assertDate, assertInt, assertRate, buildTransfer, isLiabilityTransfer } from '../domain/transfers';
import type { Account, BudgetSetting, Category, Payee, Subtransaction, Transaction, TransferShortcut } from '../domain/types';
import { type Assigned, type AssignedDone, changeAssigned, Meanwhile, putBackAssigned } from './assigned';
import { createCategoryServices } from './categoryServices';
import { type Deletion, RECONCILED, removeTransaction, restoreDeletion } from './deletion';
import { createFavouriteServices } from './favouriteServices';
import { createImportServices } from './importServices';
import { createManyServices, learnPayees } from './manyServices';
import { createRateServices } from './rateServices';
import { moveReceipts } from './receiptServices';
import type { Repository, UpsertInput } from './repository';
import { createScheduleServices, enterBill } from './scheduleServices';
import { editable, isInflowCategory, makeRateFor, MONTH_RE, must, NO_ANSWER, systemCategory } from './serviceUtils';

export type { Assigned, AssignedDone } from './assigned';
export type { CategoryDeleted, CategoryDeletion } from './categoryDeletion';
export type { CategoryInput, CategoryPatch, CreateAccountInput } from './categoryServices';
export { type Deletion, NOT_ITS_PHOTOS, RECONCILED, type Undone, UndoRefused } from './deletion';
export type { FavouriteInput, FavouritePatch } from './favouriteServices';
export type { ScheduleInput, SchedulePatch } from './scheduleServices';
export type { ImportResult } from './importServices';

export type AddTransactionInput = {
  /** Caller-chosen row id (e.g. a widget's clientId); generated when omitted. */
  id?: string;
  accountId: string;
  date: string;
  time?: string | null;
  amount: number;
  payeeName?: string | null;
  /** The id of the payee when it is a new one; generated when omitted. */
  newPayeeId?: string;
  categoryId?: string | null;
  name?: string | null;
  splits?: SplitInput[];
  /** Ignored for IQD accounts (always 1000). */
  rateMilli?: number;
  /** Default true; auto-entered scheduled rows are written unapproved. */
  approved?: boolean;
  /** The schedule that created this row (default null). */
  scheduleId?: string | null;
  /** Default 'manual'; 'captured' marks a row that came from a payment app's message. */
  categorySource?: 'manual' | 'captured';
};

export type SplitInput = {
  /** The stored part this one is (replaceSplits only): its row is changed, not replaced. */
  id?: string;
  categoryId: string;
  amount: number;
  name?: string | null;
};

export type TransactionPatch = Partial<
  Pick<
    Transaction,
    'date' | 'time' | 'amount' | 'rateMilli' | 'payeeId' | 'categoryId' | 'name' | 'cleared' | 'approved' | 'flag'
  >
> & {
  force?: boolean;
  /** Finds (case-insensitive) or creates the payee, like addTransaction; '' or null clears it. Overrides payeeId. */
  payeeName?: string | null;
  /** The payment is shown as one that isn't split. A try to split it whose answer was lost (web) is taken back: give its category too. */
  isUnsplit?: boolean;
};

/**
 * New money for a split (or a normal row becoming one): amounts carry the transaction's sign. The
 * optional non-money fields are written in the same transaction (payeeName as in TransactionPatch).
 */
export type ReplaceSplitsInput = { amount: number; splits: SplitInput[]; rateMilli?: number; force?: boolean } & Pick<
  TransactionPatch,
  'date' | 'time' | 'name' | 'payeeName'
>;

export type AddTransferInput = {
  /** Caller-chosen id of the from-side row; generated when omitted. */
  id?: string;
  /** Caller-chosen id of the to-side row; generated when omitted. */
  peerId?: string;
  /** Caller-chosen id of the fee's row; generated when omitted. */
  feeId?: string;
  fromAccountId: string;
  toAccountId: string;
  amount: number;
  receivedAmount?: number;
  fee?: number;
  date: string;
  time?: string | null;
  name?: string | null;
  /** On-budget side's category; only when exactly one side is an "I owe" account (see buildTransfer). */
  categoryId?: string | null;
  /** Default true, on both legs. */
  approved?: boolean;
  /** The schedule that created both legs (default null). */
  scheduleId?: string | null;
  /** On both legs; see AddTransactionInput. */
  categorySource?: 'manual' | 'captured';
};

/**
 * Same as AddTransferInput minus the fee (fee rows are independent expenses). `name` omitted keeps the
 * current name; `categoryId` omitted keeps the current category while the transfer still has an "I owe" side.
 */
export type UpdateTransferInput = Omit<AddTransferInput, 'fee' | 'id' | 'peerId' | 'feeId' | 'approved' | 'scheduleId' | 'categorySource'> & {
  force?: boolean;
};

/** Writers that join the transaction of `inTransaction`. */
export type TransactionWriters = {
  addTransaction(input: AddTransactionInput): Promise<Transaction>;
  addTransfer(input: AddTransferInput): Promise<Transaction[]>;
  replaceWithTransfer(transactionId: string, input: AddTransferInput): Promise<Transaction[]>;
  deleteTransaction(id: string): Promise<Deletion>;
  undoDeletion(deletion: Deletion): Promise<void>;
  /** The schedule's occurrence due on `dueDate`, entered on `date` and approved, unless it is there already. */
  enterBill(scheduleId: string, dueDate: string, date: string): Promise<Transaction>;
};

/** Fields that would desync a transfer pair if edited on one side only. */
const TRANSFER_LOCKED = ['amount', 'rateMilli', 'categoryId', 'date', 'time'] as const;


/** What was assigned to a category on the screen that the owner decided by. */
type Seen = (categoryId: string) => number;

const assertMonth = (month: string) => {
  if (!MONTH_RE.test(month)) throw new Error(`Invalid month "${month}" (expected YYYY-MM)`);
};

const norm = (s: string) => s.trim().toLowerCase();

/** IQD value of each split; the last absorbs rounding so the values sum to parentIqd. */
function splitIqd(amounts: number[], currency: CurrencyCode, rateMilli: number, parentIqd: number): number[] {
  let rest = parentIqd;
  return amounts.map((a, i) => {
    const iqd = i === amounts.length - 1 ? rest : toIqd(a, currency, rateMilli);
    rest -= iqd;
    return iqd;
  });
}

export function createServices(repo: Repository, getRate: (c: CurrencyCode) => number) {
  const rateFor = makeRateFor(getRate);

  /** On the web, what the screens show can be old: when that stopped an action, they read again. */
  const onPlan = <T>(run: (tx: Repository) => Promise<T>): Promise<T> =>
    repo.transaction(run).catch((e) => {
      if (e instanceof Meanwhile) repo.refresh?.();
      throw e;
    });

  /** Find a payee by case-insensitive trimmed name, creating it if needed; learn a manual category. */
  async function resolvePayee(tx: Repository, name: string, categoryId: string | null, newId?: string): Promise<Payee> {
    const trimmed = name.trim();
    const existing = (await tx.list<Payee>('payees')).find((p) => norm(p.name) === norm(trimmed));
    if (existing) {
      if (categoryId && existing.defaultCategoryId !== categoryId)
        return tx.upsert<Payee>('payees', { ...editable(existing), defaultCategoryId: categoryId });
      return existing;
    }
    // Only on the web can the id help (entryTries.ts). On the phone it could be that of a payee that was saved with another name.
    return tx.upsert<Payee>('payees', { ...(tx.isPiecemeal && newId ? { id: newId } : {}), name: trimmed, defaultCategoryId: categoryId });
  }

  /** A transfer category must exist and cannot be Rate change (Ready to Assign is fine: borrowed money is income). */
  async function checkTransferCategory(tx: Repository, categoryId: string | null | undefined): Promise<void> {
    if (!categoryId) return;
    const c = await must<Category>(tx, 'categories', categoryId, 'Category');
    if (c.systemKey === 'fx_rate_change') throw new Error('Rate change cannot be a transfer category');
  }

  /** Split categories must exist and not be inflow buckets; amounts must sum to the parent amount. */
  async function checkSplits(tx: Repository, splits: SplitInput[], amount: number): Promise<void> {
    for (const s of splits) {
      assertInt(s.amount, 'split amount');
      const c = await must<Category>(tx, 'categories', s.categoryId, 'Category');
      if (isInflowCategory(c)) throw new Error('Split category cannot be Ready to Assign or Rate change');
    }
    const sum = splits.reduce((s, x) => s + x.amount, 0);
    if (sum !== amount) throw new Error(`Split amounts (${sum}) must equal the amount (${amount})`);
  }

  /**
   * `stored`: the parts there are now. The ones given again keep their row, the others are deleted. On the web a save can end between
   * any two writes, so the parts come before the row that becomes a split, and new ones before the old ones go: a split always has
   * parts. Parts of a row that isn't split count for nothing.
   */
  async function writeSplits(
    tx: Repository,
    t: Pick<Transaction, 'id' | 'rateMilli' | 'amountIqd'>,
    currency: CurrencyCode,
    splits: SplitInput[],
    stored: Subtransaction[] = [],
  ): Promise<void> {
    const was = splits.map((s) => stored.find((old) => old.id === s.id));
    // The same money keeps its dinar values, also when another device rounded them another way.
    const isSameMoney =
      splits.length === stored.length &&
      splits.every((s, i) => was[i]?.amount === s.amount) &&
      stored.reduce((sum, old) => sum + old.amountIqd, 0) === t.amountIqd;
    const iqds = isSameMoney
      ? was.map((old) => old!.amountIqd)
      : splitIqd(splits.map((s) => s.amount), currency, t.rateMilli, t.amountIqd);
    for (let i = 0; i < splits.length; i++) {
      const old = was[i];
      const next = { categoryId: splits[i].categoryId, amount: splits[i].amount, amountIqd: iqds[i], name: splits[i].name ?? null };
      if (old && (Object.keys(next) as (keyof typeof next)[]).every((k) => old[k] === next[k])) continue;
      await tx.upsert<Subtransaction>('subtransactions', { ...(old ? editable(old) : {}), transactionId: t.id, ...next });
    }
    for (const old of stored) if (!was.includes(old)) await tx.softDelete('subtransactions', old.id);
  }

  /** addTransaction's body, inside the caller's transaction. */
  async function writeTransaction(tx: Repository, input: AddTransactionInput): Promise<Transaction> {
    assertDate(input.date);
    assertInt(input.amount, 'amount');
    const account = await must<Account>(tx, 'accounts', input.accountId, 'Account');
    const rateMilli = account.currency === 'IQD' ? 1000 : (input.rateMilli ?? rateFor(account.currency));
    assertRate(rateMilli);
    const amountIqd = toIqd(input.amount, account.currency, rateMilli);
    const splits = input.splits && input.splits.length > 0 ? input.splits : null;
    const categoryId = splits ? null : (input.categoryId ?? null);
    if (splits) await checkSplits(tx, splits, input.amount);
    const categorySource = input.categorySource ?? 'manual';
    const approved = input.approved ?? true;
    // The category of an automatic captured row is a guess, so the payee does not learn it.
    const learned = categorySource === 'captured' && !approved ? null : categoryId;
    const payee = input.payeeName?.trim() ? await resolvePayee(tx, input.payeeName, learned, input.newPayeeId) : null;
    const id = input.id ?? uuidv7();
    if (splits) {
      const stored = input.id ? await tx.list<Subtransaction>('subtransactions', { transactionId: id }) : []; // an earlier try's
      await writeSplits(tx, { id, rateMilli, amountIqd }, account.currency, splits, stored);
    }
    return tx.upsert<Transaction>('transactions', {
      id,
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
      approved,
      categorySource,
      flag: null,
      scheduleId: input.scheduleId ?? null,
    });
  }

  /** addTransfer's body, inside the caller's transaction. */
  async function writeTransfer(tx: Repository, input: AddTransferInput): Promise<Transaction[]> {
    if (input.fromAccountId === input.toAccountId) throw new Error('Cannot transfer to the same account');
    const from = await must<Account>(tx, 'accounts', input.fromAccountId, 'Account');
    const to = await must<Account>(tx, 'accounts', input.toAccountId, 'Account');
    await checkTransferCategory(tx, input.categoryId);
    const fees = await systemCategory(tx, 'bank_fees');
    const rows = buildTransfer({ ...input, from, to, feeCategoryId: fees.id, rateMilliFrom: rateFor(from.currency) }).map(
      (r) => ({
        ...r,
        approved: input.approved ?? true,
        scheduleId: r.kind === 'transfer' ? (input.scheduleId ?? null) : null,
        categorySource: input.categorySource ?? 'manual',
      }),
    );
    // Both legs (and the fee) in one write: a single statement on the web, so never one-sided.
    return tx.upsertMany<Transaction>('transactions', rows.map((r) => editable(r)));
  }

  /** replaceWithTransfer's body, inside the caller's transaction. */
  async function rewriteAsTransfer(tx: Repository, transactionId: string, input: AddTransferInput): Promise<Transaction[]> {
    const t = await must<Transaction>(tx, 'transactions', transactionId, 'Transaction');
    if (t.kind !== 'normal') throw new Error('Only a plain transaction can become a transfer');
    if ((await removeTransaction(tx, t.id, { keepsPhotos: true })).isUnsure) throw new Error(NO_ANSWER);
    // The memo goes on both legs, as for any transfer: editing one takes it from the leg the money left.
    const rows = await writeTransfer(tx, { ...input, name: input.name ?? t.name });
    // For its account this leg is the same payment, so its cleared balance stays.
    const saved = await Promise.all(
      rows.map((r) =>
        r.kind === 'transfer' && r.accountId === t.accountId
          ? tx.upsert<Transaction>('transactions', { ...editable(r), cleared: t.cleared, flag: t.flag })
          : r,
      ),
    );
    // Nothing shows photos on a transfer yet, but the owner didn't remove them.
    const leg = rows.find((r) => r.kind === 'transfer' && r.accountId === t.accountId) ?? rows[0];
    await moveReceipts(tx, t.id, leg.id);
    return saved;
  }

  const categoryServices = createCategoryServices(repo, rateFor);

  /** Writes a synced per-budget setting; one row per (budget, key) via a deterministic id. */
  async function setBudgetSetting(key: string, value: string): Promise<BudgetSetting> {
    const { budgetId } = await systemCategory(repo, 'rta');
    return repo.upsert<BudgetSetting>('budget_settings', { id: budgetSettingId(budgetId, key), key, value });
  }

  return {
    ...categoryServices,
    ...createRateServices(repo),
    ...createFavouriteServices(repo),
    ...createManyServices(repo),
    ...createScheduleServices(repo, { writeTransaction, writeTransfer, resolvePayee }),
    ...createImportServices(repo, {
      rateFor,
      createGroup: categoryServices.createGroup,
      createCategory: categoryServices.createCategory,
      createAccount: categoryServices.createAccount,
    }),

    setBudgetSetting,

    /** "Not a bill": hides a detected bill suggestion on every device. */
    async dismissBill(billKey: string): Promise<void> {
      await setBudgetSetting(billSettingKey(billKey), '1');
    },

    /** `also` runs in the same transaction, after the payment is written: both happen or neither. The same for the others that take it. */
    addTransaction(input: AddTransactionInput, also?: () => Promise<void>): Promise<Transaction> {
      return repo.transaction(async (tx) => {
        const saved = await writeTransaction(tx, input);
        await also?.();
        return saved;
      });
    },

    /**
     * Recomputes amountIqd when amount or rate changes (and split subs' amountIqd on a rate change).
     * Reconciled rows need `force: true`. Transfer rows only take name/flag/cleared/approved/payee
     * edits; use updateTransfer for the rest.
     */
    async updateTransaction(id: string, patch: TransactionPatch): Promise<Transaction> {
      const { force, payeeName, isUnsplit, ...given } = patch;
      // An explicitly undefined field means "unchanged", not "clear".
      const changes = Object.fromEntries(Object.entries(given).filter(([, v]) => v !== undefined)) as typeof given;
      if (changes.date !== undefined) assertDate(changes.date);
      if (changes.amount !== undefined) assertInt(changes.amount, 'amount');
      if (changes.rateMilli !== undefined) assertRate(changes.rateMilli);
      return repo.transaction(async (tx) => {
        const t = await must<Transaction>(tx, 'transactions', id, 'Transaction');
        if (t.cleared === 'reconciled' && !force) throw new Error(RECONCILED);
        if (isUnsplit && t.kind === 'split') t.kind = 'normal';
        if (t.kind === 'transfer') {
          const locked = TRANSFER_LOCKED.filter((k) => changes[k] !== undefined);
          if (locked.length) throw new Error(`Cannot change ${locked.join(', ')} of a transfer row; edit the transfer with updateTransfer`);
        }
        const account = await must<Account>(tx, 'accounts', t.accountId, 'Account');
        if (account.currency === 'IQD' && changes.rateMilli !== undefined)
          throw new Error('IQD transactions always use rateMilli 1000');
        if (t.kind === 'split') {
          if (changes.amount !== undefined && changes.amount !== t.amount)
            throw new Error('Cannot change the amount of a split transaction; edit its splits');
          if (changes.categoryId !== undefined)
            throw new Error('Cannot set a category on a split transaction; edit its splits');
        }
        const next = { ...editable(t), ...changes };
        if (payeeName !== undefined) {
          // The payee learns a category only when this patch sets one.
          const learn = changes.categoryId !== undefined ? changes.categoryId : null;
          next.payeeId = payeeName?.trim() ? (await resolvePayee(tx, payeeName, learn)).id : null;
        }
        if (changes.amount !== undefined || changes.rateMilli !== undefined)
          next.amountIqd = toIqd(next.amount, account.currency, next.rateMilli);
        if (t.kind === 'split' && changes.rateMilli !== undefined) {
          const subs = (await tx.list<Subtransaction>('subtransactions', { transactionId: t.id })).sort((a, b) =>
            a.id < b.id ? -1 : 1,
          );
          const iqds = splitIqd(subs.map((s) => s.amount), account.currency, next.rateMilli, next.amountIqd);
          for (let i = 0; i < subs.length; i++)
            await tx.upsert<Subtransaction>('subtransactions', { ...editable(subs[i]), amountIqd: iqds[i] });
        }
        if (changes.categoryId !== undefined) {
          next.categorySource = 'manual';
          if (changes.categoryId && next.payeeId) await learnPayees(tx, [next.payeeId], changes.categoryId);
        }
        const saved = await tx.upsert<Transaction>('transactions', next);
        if (isUnsplit)
          for (const s of await tx.list<Subtransaction>('subtransactions', { transactionId: id })) await tx.softDelete('subtransactions', s.id);
        return saved;
      });
    },

    /**
     * Sets a split's (or a normal row's, which becomes a split) amount, rate and splits in one write:
     * a part given with its `id` keeps its row, other stored parts are soft-deleted, new ones inserted. Needs at least two.
     */
    async replaceSplits(id: string, input: ReplaceSplitsInput): Promise<Transaction> {
      assertInt(input.amount, 'amount');
      if (input.rateMilli !== undefined) assertRate(input.rateMilli);
      if (input.date !== undefined) assertDate(input.date);
      if (input.splits.length < 2) throw new Error('A split needs at least two parts');
      const ids = input.splits.flatMap((s) => s.id ?? []);
      if (new Set(ids).size < ids.length) throw new Error('A part of a split is given twice');
      return repo.transaction(async (tx) => {
        const t = await must<Transaction>(tx, 'transactions', id, 'Transaction');
        if (t.kind !== 'split' && t.kind !== 'normal') throw new Error(`Cannot split a ${t.kind} transaction`);
        if (t.cleared === 'reconciled' && !input.force) throw new Error(RECONCILED);
        const account = await must<Account>(tx, 'accounts', t.accountId, 'Account');
        await checkSplits(tx, input.splits, input.amount);
        const rateMilli = account.currency === 'IQD' ? 1000 : (input.rateMilli ?? t.rateMilli);
        const payeeId =
          input.payeeName === undefined
            ? t.payeeId
            : input.payeeName?.trim()
              ? (await resolvePayee(tx, input.payeeName, null)).id
              : null;
        const amountIqd = toIqd(input.amount, account.currency, rateMilli);
        const stored = await tx.list<Subtransaction>('subtransactions', { transactionId: t.id });
        await writeSplits(tx, { id: t.id, rateMilli, amountIqd }, account.currency, input.splits, stored);
        return tx.upsert<Transaction>('transactions', {
          ...editable(t),
          date: input.date ?? t.date,
          time: input.time !== undefined ? input.time : t.time,
          name: input.name !== undefined ? input.name : t.name,
          payeeId,
          kind: 'split',
          categoryId: null,
          categorySource: 'manual',
          amount: input.amount,
          rateMilli,
          amountIqd,
        });
      });
    },

    /**
     * Soft-deletes the row, its subtransactions, its photos, and its transfer peer. Reconciled rows need
     * `force: true`. A transfer's fee row is an independent expense and is not deleted with it. Returns what undoDeletion needs.
     */
    deleteTransaction(id: string, opts?: { force?: boolean }): Promise<Deletion> {
      return repo.transaction((tx) => removeTransaction(tx, id, opts));
    },

    /**
     * Brings back exactly what that deletion took away. Throws UndoRefused, in words for the owner, when it can't come back whole;
     * after any other error it can be called again (on the web it isn't atomic, see NOT_ITS_PHOTOS).
     */
    undoDeletion(deletion: Deletion): Promise<void> {
      return repo.transaction((tx) => restoreDeletion(tx, deletion));
    },

    addTransfer(input: AddTransferInput, also?: () => Promise<void>): Promise<Transaction[]> {
      return repo.transaction(async (tx) => {
        const saved = await writeTransfer(tx, input);
        await also?.();
        return saved;
      });
    },

    /**
     * Deletes a plain, unreconciled row and writes the transfer that it was a part of, as one change. The leg in the
     * row's account keeps its cleared state and flag; the memo is kept too.
     */
    replaceWithTransfer(transactionId: string, input: AddTransferInput): Promise<Transaction[]> {
      return repo.transaction((tx) => rewriteAsTransfer(tx, transactionId, input));
    },

    /** Several writes that stand or fall together. `fn` may use only `tx` and `write`: anything else waits for ever. */
    inTransaction<R>(fn: (tx: Repository, write: TransactionWriters) => Promise<R>): Promise<R> {
      return repo.transaction((tx) =>
        fn(tx, {
          addTransaction: (input) => writeTransaction(tx, input),
          addTransfer: (input) => writeTransfer(tx, input),
          replaceWithTransfer: (id, input) => rewriteAsTransfer(tx, id, input),
          deleteTransaction: (id) => removeTransaction(tx, id),
          undoDeletion: (deletion) => restoreDeletion(tx, deletion),
          enterBill: (id, dueDate, date) => enterBill(tx, { writeTransaction, writeTransfer, resolvePayee }, id, dueDate, date),
        }),
      );
    },

    /**
     * Rebuilds both sides of a transfer (called with either side's id), keeping both ids and each
     * side's cleared/approved/flag/payee and where it came from. The fee row is an independent expense and is not touched.
     */
    async updateTransfer(transactionId: string, input: UpdateTransferInput): Promise<Transaction[]> {
      if (input.fromAccountId === input.toAccountId) throw new Error('Cannot transfer to the same account');
      return repo.transaction(async (tx) => {
        const t = await must<Transaction>(tx, 'transactions', transactionId, 'Transaction');
        if (t.kind !== 'transfer' || !t.transferPeerId) throw new Error('Transaction is not a transfer');
        const peer = await must<Transaction>(tx, 'transactions', t.transferPeerId, 'Transfer peer');
        if ((t.cleared === 'reconciled' || peer.cleared === 'reconciled') && !input.force)
          throw new Error(RECONCILED);
        const [oldFrom, oldTo] = t.amount < 0 ? [t, peer] : [peer, t];
        const from = await must<Account>(tx, 'accounts', input.fromAccountId, 'Account');
        const to = await must<Account>(tx, 'accounts', input.toAccountId, 'Account');
        await checkTransferCategory(tx, input.categoryId);
        const keptCategory = isLiabilityTransfer(from, to) ? (oldFrom.categoryId ?? oldTo.categoryId) : null;
        const [bf, bt] = buildTransfer({
          ...input,
          name: input.name !== undefined ? input.name : oldFrom.name,
          categoryId: input.categoryId !== undefined ? input.categoryId : keptCategory,
          fee: 0,
          from,
          to,
          feeCategoryId: '',
          rateMilliFrom: rateFor(from.currency),
        });
        const keep = (old: Transaction) => ({ id: old.id, cleared: old.cleared, approved: old.approved, flag: old.flag, payeeId: old.payeeId, scheduleId: old.scheduleId, categorySource: old.categorySource });
        return tx.upsertMany<Transaction>('transactions', [
          { ...editable(bf), ...keep(oldFrom), transferPeerId: oldTo.id },
          { ...editable(bt), ...keep(oldTo), transferPeerId: oldFrom.id },
        ]);
      });
    },

    /** Marks the row (and its transfer peer) approved; allowed on reconciled rows. */
    async approveTransaction(id: string): Promise<void> {
      await repo.transaction(async (tx) => {
        const t = await must<Transaction>(tx, 'transactions', id, 'Transaction');
        const peer = t.transferPeerId ? await tx.get<Transaction>('transactions', t.transferPeerId) : null;
        for (const row of peer ? [t, peer] : [t])
          if (!row.approved) await tx.upsert<Transaction>('transactions', { ...editable(row), approved: true });
      });
    },

    saveShortcut(input: UpsertInput<TransferShortcut>): Promise<TransferShortcut> {
      return repo.upsert<TransferShortcut>('transfer_shortcuts', input);
    },
    listShortcuts(): Promise<TransferShortcut[]> {
      return repo.list<TransferShortcut>('transfer_shortcuts');
    },

    /**
     * Sets (replaces) the assigned value for a category in a month. This and the two below: null when nothing changes; `earlier` is what
     * the same action returned when it could not know whether it was done (web).
     */
    async assign(categoryId: string, month: string, amountIqd: number): Promise<AssignedDone | null> {
      assertMonth(month);
      assertInt(amountIqd, 'amount');
      return onPlan((tx) => changeAssigned(tx, [{ categoryId, month }], () => [amountIqd]));
    },

    /**
     * Adds each amount to the category's current assignment for the month, atomically. `seen`: what the owner saw assigned to each
     * category; when that isn't so any more, nothing is written.
     */
    async assignMany(month: string, adds: Record<string, number>, seen?: Seen): Promise<AssignedDone | null> {
      assertMonth(month);
      for (const v of Object.values(adds)) assertInt(v, 'amount');
      const places = Object.keys(adds).map((categoryId) => ({ categoryId, month }));
      return onPlan((tx) => changeAssigned(tx, places, (was) => places.map((p) => was(p) + adds[p.categoryId]), seen && places.map((p) => seen(p.categoryId))));
    },

    async moveMoney(fromCategoryId: string, toCategoryId: string, month: string, amountIqd: number, seen?: Seen): Promise<AssignedDone | null> {
      assertMonth(month);
      assertInt(amountIqd, 'amount');
      if (fromCategoryId === toCategoryId) throw new Error('Cannot move money to the same category');
      const [from, to] = [fromCategoryId, toCategoryId].map((categoryId) => ({ categoryId, month }));
      return onPlan((tx) => changeAssigned(tx, [from, to], (was) => [was(from) - amountIqd, was(to) + amountIqd], seen && [seen(fromCategoryId), seen(toCategoryId)]));
    },

    /** Takes back one of the three above, whole or not at all. After an error that isn't UndoRefused it can be called again. */
    undoAssigned(assigned: Assigned): Promise<void> {
      return repo.transaction((tx) => putBackAssigned(tx, assigned));
    },
  };
}

export type Services = ReturnType<typeof createServices>;
