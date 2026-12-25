import { assertRule, occurrenceAt, occurrenceId, planCatchUp, scheduleIdFrom, type Occurrence } from '../domain/schedule';
import { assertDate, assertInt, isLiabilityTransfer } from '../domain/transfers';
import type { Account, Category, Payee, ScheduleRule, ScheduledTransaction, Transaction } from '../domain/types';
import { type Repository, UNDONE_FLAG, type UpsertInput } from './repository';
import { editable, must, today as localToday } from './serviceUtils';
import type { AddTransactionInput, AddTransferInput } from './services';

export type ScheduleInput = {
  accountId: string;
  transferAccountId?: string | null;
  categoryId?: string | null;
  payeeName?: string | null;
  name?: string | null;
  /** Minor units in the account's currency, signed like transactions; a transfer's is the from side (negative). */
  amount: number;
  rule: ScheduleRule;
  /** The first occurrence's date (index 0). */
  startDate: string;
  endDate?: string | null;
  maxCount?: number | null;
  remind: boolean;
  /** An existing transaction (either leg of a transfer) that is occurrence 0; the schedule then starts at index 1. */
  firstTransactionId?: string;
  /** Caller-chosen id, without `firstTransactionId`; generated when omitted. */
  id?: string;
  /** See AddTransactionInput. */
  newPayeeId?: string;
  /** Web: an earlier try can have written the schedule and what it enters. All of it gets what is given now, and the rest goes. */
  isAgain?: boolean;
};

export type SchedulePatch = Partial<Omit<ScheduleInput, 'firstTransactionId' | 'id' | 'newPayeeId' | 'isAgain'>>;

/** The transaction-scoped writers and payee lookup of createServices. */
export type ScheduleWriters = {
  writeTransaction(tx: Repository, input: AddTransactionInput): Promise<Transaction>;
  writeTransfer(tx: Repository, input: AddTransferInput): Promise<Transaction[]>;
  resolvePayee(tx: Repository, name: string, categoryId: string | null, newId?: string): Promise<Payee>;
};

/** The stored fields of a schedule that a caller sets (counting fields excluded). */
type ScheduleFields = Omit<
  ScheduledTransaction,
  'id' | 'budgetId' | 'updatedAt' | 'deleted' | 'anchorDay' | 'enteredCount' | 'nextDate'
>;

const anchorOf = (date: string) => Number(date.slice(8, 10));
const sameRule = (a: ScheduleRule, b: ScheduleRule) => a.freq === b.freq && a.every === b.every;

/** Throws unless the fields describe a schedule that can be entered (accounts must exist). */
async function validate(tx: Repository, f: ScheduleFields): Promise<void> {
  assertRule(f.rule);
  assertDate(f.startDate);
  if (f.endDate !== null) {
    assertDate(f.endDate);
    if (f.endDate < f.startDate) throw new Error('The end date cannot be before the first date');
  }
  if (f.maxCount !== null && (!Number.isInteger(f.maxCount) || f.maxCount < 1))
    throw new Error('Repeat count must be at least 1');
  assertInt(f.amount, 'amount');
  if (f.amount === 0) throw new Error('Amount cannot be zero');
  const account = await must<Account>(tx, 'accounts', f.accountId, 'Account');
  if (f.transferAccountId !== null) {
    if (f.transferAccountId === f.accountId) throw new Error('Cannot transfer to the same account');
    const to = await must<Account>(tx, 'accounts', f.transferAccountId, 'Account');
    if (to.currency !== account.currency) throw new Error('Repeating transfers need two accounts in the same currency');
    if (f.amount > 0) throw new Error('A repeating transfer amount must be negative (money leaving the first account)');
    if (f.categoryId !== null && !isLiabilityTransfer(account, to))
      throw new Error('Only a transfer to or from one "I owe" account can have a category');
  }
}

/** Throws unless the account is live and open (a closed account takes no new scheduled rows). */
async function openAccount(tx: Repository, id: string): Promise<Account> {
  const a = await tx.get<Account>('accounts', id);
  if (!a) throw new Error("This schedule's account was deleted. Pick another.");
  if (a.closed) throw new Error(`${a.name} is closed. Reopen it or pick another account for this schedule.`);
  return a;
}

const wasUndone = (t: Transaction) => t.deleted && t.flag === UNDONE_FLAG;

/**
 * Writes one occurrence, dated `date`, under its deterministic id(s); returns how many were written
 * (0 or 1, a transfer counting once). An occurrence whose row exists, live or soft-deleted, is never
 * rewritten: a deleted or edited entry stays that way. The caller counts the occurrence either way.
 * The exceptions are a row that a restore undid (see UNDONE_FLAG), and `isAgain` (see ScheduleInput).
 */
async function enterOccurrence(
  tx: Repository,
  writers: ScheduleWriters,
  s: ScheduledTransaction,
  occ: Occurrence,
  opts: { date: string; approved: boolean; isAgain?: boolean },
): Promise<number> {
  const id = occurrenceId(s.id, occ.date);
  const peerId = occurrenceId(s.id, occ.date, 'to');
  const blocks = (t: Transaction | null) => !opts.isAgain && t !== null && !wasUndone(t);
  if (blocks(await tx.getIncludingDeleted<Transaction>('transactions', id))) return 0;
  if (s.transferAccountId !== null && blocks(await tx.getIncludingDeleted<Transaction>('transactions', peerId))) return 0;

  await openAccount(tx, s.accountId);
  if (s.categoryId !== null && !(await tx.get<Category>('categories', s.categoryId)))
    throw new Error("This schedule's category was deleted. Pick another.");
  if (s.transferAccountId !== null) {
    await openAccount(tx, s.transferAccountId);
    await writers.writeTransfer(tx, {
      id,
      peerId,
      fromAccountId: s.accountId,
      toAccountId: s.transferAccountId,
      amount: -s.amount,
      fee: 0,
      date: opts.date,
      name: s.name,
      categoryId: s.categoryId,
      approved: opts.approved,
      scheduleId: s.id,
    });
  } else {
    const payee = s.payeeId ? await tx.get<Payee>('payees', s.payeeId) : null;
    await writers.writeTransaction(tx, {
      id,
      accountId: s.accountId,
      date: opts.date,
      amount: s.amount,
      payeeName: payee?.name ?? null,
      categoryId: s.categoryId,
      name: s.name,
      approved: opts.approved,
      scheduleId: s.id,
    });
  }
  return 1;
}

/** Stores enteredCount and the nextDate it implies (null once finished). */
function saveCounts(tx: Repository, s: ScheduledTransaction, enteredCount: number): Promise<ScheduledTransaction> {
  return tx.upsert<ScheduledTransaction>('scheduled_transactions', {
    ...editable(s),
    enteredCount,
    nextDate: occurrenceAt(s, enteredCount),
  });
}

/**
 * Enters the occurrence due on `dueDate`, dated `date` and approved, and returns its row (a transfer's from side). An
 * occurrence that is there already is only returned, so repeating the call never enters the next one.
 */
export async function enterBill(tx: Repository, writers: ScheduleWriters, scheduleId: string, dueDate: string, date: string): Promise<Transaction> {
  const id = occurrenceId(scheduleId, dueDate);
  const stored = await tx.getIncludingDeleted<Transaction>('transactions', id);
  if (stored && !wasUndone(stored)) {
    if (stored.deleted) throw new Error('This bill was already entered, and then deleted.');
    return stored;
  }
  const s = await must<ScheduledTransaction>(tx, 'scheduled_transactions', scheduleId, 'Schedule');
  if (s.nextDate !== dueDate) throw new Error('The next date of this bill has changed.');
  assertDate(date);
  await enterOccurrence(tx, writers, s, { index: s.enteredCount, date: dueDate }, { date, approved: true });
  await saveCounts(tx, s, s.enteredCount + 1);
  return must<Transaction>(tx, 'transactions', id, 'Transaction');
}

/** Scheduled transactions: create/edit/skip/enter now, and auto-entering due occurrences (spread into createServices). */
export function createScheduleServices(repo: Repository, writers: ScheduleWriters) {
  async function payeeIdFor(tx: Repository, name: string | null | undefined, newId?: string): Promise<string | null> {
    return name?.trim() ? (await writers.resolvePayee(tx, name, null, newId)).id : null;
  }

  /** Enters every due occurrence (≤ today, 60-day rule) and saves the advanced counters. */
  async function catchUp(
    tx: Repository,
    s: ScheduledTransaction,
    today: string,
    approved: boolean,
    isAgain = false,
  ): Promise<{ schedule: ScheduledTransaction; entered: number }> {
    const plan = planCatchUp(s, today);
    let entered = 0;
    for (const occ of plan.enter) entered += await enterOccurrence(tx, writers, s, occ, { date: occ.date, approved, isAgain });
    if (plan.nextIndex === s.enteredCount) return { schedule: s, entered };
    return { schedule: await saveCounts(tx, s, plan.nextIndex), entered };
  }

  /**
   * Saves the schedule whose occurrence 0 is the stored transaction `firstId`, then links that row
   * (both legs of a transfer). Safe to repeat after a part-way failure (web writes are not atomic)
   * and on a second device: the id comes from the transaction, and the schedule is written already
   * past occurrence 0, so it is never due for a row the user has recorded.
   */
  async function saveFromFirst(tx: Repository, fields: ScheduleFields, firstId: string, isAgain: boolean): Promise<ScheduledTransaction> {
    const first = await must<Transaction>(tx, 'transactions', firstId, 'Transaction');
    const peer = first.transferPeerId ? await tx.get<Transaction>('transactions', first.transferPeerId) : null;
    const rows = peer ? [first, peer] : [first];

    // A deleted schedule's id is not reused: its occurrence ids may belong to rows it entered.
    const storedAt = (n: number) =>
      tx.getIncludingDeleted<ScheduledTransaction>('scheduled_transactions', scheduleIdFrom(first, n));
    let n = 0;
    let stored = await storedAt(n);
    while (stored?.deleted) stored = await storedAt(++n);

    const anchorDay = anchorOf(fields.startDate);
    let timing: Partial<ScheduledTransaction> = {
      anchorDay,
      enteredCount: 1,
      nextDate: occurrenceAt({ ...fields, anchorDay }, 1),
    };
    if (stored && !isAgain) {
      const entered = await tx.list<Transaction>('transactions', { scheduleId: stored.id });
      if (stored.enteredCount !== 1 || entered.some((t) => rows.every((r) => r.id !== t.id))) {
        // Already running (entered, skipped or re-anchored since): its dates and counters stand.
        const { rule, startDate, endDate, maxCount, enteredCount, nextDate } = stored;
        timing = { rule, startDate, anchorDay: stored.anchorDay, endDate, maxCount, enteredCount, nextDate };
      }
    }
    const s = await tx.upsert<ScheduledTransaction>('scheduled_transactions', {
      ...fields,
      ...timing,
      id: scheduleIdFrom(first, n),
    } as UpsertInput<ScheduledTransaction>);
    for (const row of rows) await tx.upsert<Transaction>('transactions', { ...editable(row), scheduleId: s.id });
    return s;
  }

  /** The rows that an earlier try entered on other dates, or as the other leg of a transfer that is now a payment. */
  async function dropOthers(tx: Repository, s: ScheduledTransaction, firstId: string | undefined): Promise<void> {
    const entered = await tx.list<Transaction>('transactions', { scheduleId: s.id });
    const first = entered.find((t) => t.id === firstId);
    const own = new Set([firstId, first?.transferPeerId]);
    for (let n = first ? 1 : 0; n < s.enteredCount; n++) {
      const date = occurrenceAt(s, n);
      if (date === null) break;
      own.add(occurrenceId(s.id, date));
      if (s.transferAccountId !== null) own.add(occurrenceId(s.id, date, 'to'));
    }
    for (const t of entered) if (!own.has(t.id)) await tx.softDelete('transactions', t.id);
  }

  return {
    /**
     * Saves a schedule starting at `startDate` and enters its occurrences due by `today` approved
     * (the user just confirmed them). With `firstTransactionId`, that row is occurrence 0, and
     * repeating the call updates the same schedule (see saveFromFirst).
     */
    async createSchedule(input: ScheduleInput, today: string = localToday(), also?: () => Promise<void>): Promise<ScheduledTransaction> {
      return repo.transaction(async (tx) => {
        const fields: ScheduleFields = {
          accountId: input.accountId,
          transferAccountId: input.transferAccountId ?? null,
          categoryId: input.categoryId ?? null,
          payeeId: null,
          name: input.name ?? null,
          amount: input.amount,
          rule: input.rule,
          startDate: input.startDate,
          endDate: input.endDate ?? null,
          maxCount: input.maxCount ?? null,
          remind: input.remind,
        };
        await validate(tx, fields);
        if (fields.transferAccountId === null) fields.payeeId = await payeeIdFor(tx, input.payeeName, input.newPayeeId);
        const s = input.firstTransactionId
          ? await saveFromFirst(tx, fields, input.firstTransactionId, input.isAgain ?? false)
          : await tx.upsert<ScheduledTransaction>('scheduled_transactions', {
              ...(input.id ? { id: input.id } : {}),
              ...fields,
              anchorDay: anchorOf(fields.startDate),
              enteredCount: 0,
              nextDate: fields.startDate,
            });
        const { schedule } = await catchUp(tx, s, today, true, input.isAgain);
        if (input.isAgain) await dropOthers(tx, schedule, input.firstTransactionId);
        await also?.();
        return schedule;
      });
    },

    /**
     * Edits a schedule. Changing `rule` or `startDate` re-anchors: the new start (default: the
     * current nextDate) becomes occurrence 0 and maxCount becomes the remaining count. Other edits
     * keep counting. Entered transactions are not changed; occurrences due by `today` are entered
     * approved, as on create.
     */
    async updateSchedule(id: string, patch: SchedulePatch, today: string = localToday()): Promise<ScheduledTransaction> {
      return repo.transaction(async (tx) => {
        const s = await must<ScheduledTransaction>(tx, 'scheduled_transactions', id, 'Schedule');
        const { payeeName, ...rest } = patch;
        // A full edit form sends every field: only values that differ from the stored ones are edits
        // (an unchanged startDate or maxCount must not pin a re-anchor to the old start and count).
        const stored = s as unknown as Record<string, unknown>;
        const changes = Object.fromEntries(
          Object.entries(rest).filter(([k, v]) =>
            v === undefined ? false : k === 'rule' ? !sameRule(v as ScheduleRule, s.rule) : v !== stored[k],
          ),
        ) as Omit<SchedulePatch, 'payeeName'>;
        const { id: _id, anchorDay: _a, enteredCount: _e, nextDate: _n, ...current } = editable(s);
        const fields: ScheduleFields = { ...current, ...changes };

        let enteredCount = s.enteredCount;
        if (changes.rule !== undefined || changes.startDate !== undefined) {
          fields.startDate = changes.startDate ?? s.nextDate ?? today;
          if (changes.maxCount === undefined && s.maxCount !== null)
            fields.maxCount = Math.max(s.maxCount - s.enteredCount, 1);
          enteredCount = 0;
        }
        await validate(tx, fields);
        if (fields.transferAccountId !== null) fields.payeeId = null;
        else if (payeeName !== undefined) fields.payeeId = await payeeIdFor(tx, payeeName);

        const anchorDay = anchorOf(fields.startDate);
        const shape = { ...fields, anchorDay };
        const saved = await tx.upsert<ScheduledTransaction>('scheduled_transactions', {
          ...fields,
          id: s.id,
          anchorDay,
          enteredCount,
          nextDate: occurrenceAt(shape, enteredCount),
        });
        return (await catchUp(tx, saved, today, true)).schedule;
      });
    },

    /** Soft-deletes the schedule; the transactions it entered stay. */
    async deleteSchedule(id: string): Promise<void> {
      await repo.transaction(async (tx) => {
        await must<ScheduledTransaction>(tx, 'scheduled_transactions', id, 'Schedule');
        await tx.softDelete('scheduled_transactions', id);
      });
    },

    /** Passes over the next occurrence without a transaction (it still counts toward maxCount). */
    async skipNext(id: string): Promise<ScheduledTransaction> {
      return repo.transaction(async (tx) => {
        const s = await must<ScheduledTransaction>(tx, 'scheduled_transactions', id, 'Schedule');
        if (s.nextDate === null) throw new Error('This schedule has finished');
        return saveCounts(tx, s, s.enteredCount + 1);
      });
    },

    /** Enters the next occurrence now: dated `today`, approved, with the id of its scheduled date. */
    async enterNow(id: string, today: string = localToday()): Promise<ScheduledTransaction> {
      assertDate(today);
      return repo.transaction(async (tx) => {
        const s = await must<ScheduledTransaction>(tx, 'scheduled_transactions', id, 'Schedule');
        if (s.nextDate === null) throw new Error('This schedule has finished');
        await enterOccurrence(tx, writers, s, { index: s.enteredCount, date: s.nextDate }, { date: today, approved: true });
        return saveCounts(tx, s, s.enteredCount + 1);
      });
    },

    /**
     * Enters every due occurrence of every schedule, unapproved; returns how many were written (a
     * transfer counting once). Each schedule runs in its own transaction: one that fails (account
     * deleted or closed, category deleted) is logged, or passed to `onFailure`, and left due, and the rest still run.
     */
    async autoEnterDue(
      today: string = localToday(),
      onFailure: (scheduleId: string, e: unknown) => void = (id, e) => console.warn('Could not enter scheduled', id, e),
    ): Promise<number> {
      assertDate(today);
      const due = (await repo.list<ScheduledTransaction>('scheduled_transactions')).filter(
        (s) => s.nextDate !== null && s.nextDate <= today,
      );
      let total = 0;
      for (const listed of due) {
        try {
          total += await repo.transaction(async (tx) => {
            const s = await tx.get<ScheduledTransaction>('scheduled_transactions', listed.id);
            if (!s || s.nextDate === null || s.nextDate > today) return 0;
            return (await catchUp(tx, s, today, false)).entered;
          });
        } catch (e) {
          onFailure(listed.id, e);
        }
      }
      return total;
    },
  };
}
