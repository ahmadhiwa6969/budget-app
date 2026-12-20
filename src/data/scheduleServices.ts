import { assertRule, occurrenceAt, occurrenceId, planCatchUp, type Occurrence } from '../domain/schedule';
import { assertDate, assertInt, isLiabilityTransfer } from '../domain/transfers';
import type { Account, Category, Payee, ScheduleRule, ScheduledTransaction, Transaction } from '../domain/types';
import type { Repository } from './repository';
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
};

export type SchedulePatch = Partial<Omit<ScheduleInput, 'firstTransactionId'>>;

/** The transaction-scoped writers and payee lookup of createServices. */
export type ScheduleWriters = {
  writeTransaction(tx: Repository, input: AddTransactionInput): Promise<Transaction>;
  writeTransfer(tx: Repository, input: AddTransferInput): Promise<Transaction[]>;
  resolvePayee(tx: Repository, name: string, categoryId: string | null): Promise<Payee>;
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

/**
 * Writes one occurrence, dated `date`, under its deterministic id(s); returns how many were written
 * (0 or 1, a transfer counting once). An occurrence whose row exists, live or soft-deleted, is never
 * rewritten: a deleted or edited entry stays that way. The caller counts the occurrence either way.
 */
async function enterOccurrence(
  tx: Repository,
  writers: ScheduleWriters,
  s: ScheduledTransaction,
  occ: Occurrence,
  opts: { date: string; approved: boolean },
): Promise<number> {
  const id = occurrenceId(s.id, occ.date);
  const peerId = occurrenceId(s.id, occ.date, 'to');
  if (await tx.getIncludingDeleted<Transaction>('transactions', id)) return 0;
  if (s.transferAccountId !== null && (await tx.getIncludingDeleted<Transaction>('transactions', peerId))) return 0;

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

/** Scheduled transactions: create/edit/skip/enter now, and auto-entering due occurrences (spread into createServices). */
export function createScheduleServices(repo: Repository, writers: ScheduleWriters) {
  async function payeeIdFor(tx: Repository, name: string | null | undefined): Promise<string | null> {
    return name?.trim() ? (await writers.resolvePayee(tx, name, null)).id : null;
  }

  /** Enters every due occurrence (≤ today, 60-day rule) and saves the advanced counters. */
  async function catchUp(
    tx: Repository,
    s: ScheduledTransaction,
    today: string,
    approved: boolean,
  ): Promise<{ schedule: ScheduledTransaction; entered: number }> {
    const plan = planCatchUp(s, today);
    let entered = 0;
    for (const occ of plan.enter) entered += await enterOccurrence(tx, writers, s, occ, { date: occ.date, approved });
    if (plan.nextIndex === s.enteredCount) return { schedule: s, entered };
    return { schedule: await saveCounts(tx, s, plan.nextIndex), entered };
  }

  /** Stores enteredCount and the nextDate it implies (null once finished). */
  function saveCounts(tx: Repository, s: ScheduledTransaction, enteredCount: number): Promise<ScheduledTransaction> {
    return tx.upsert<ScheduledTransaction>('scheduled_transactions', {
      ...editable(s),
      enteredCount,
      nextDate: occurrenceAt(s, enteredCount),
    });
  }

  return {
    /**
     * Saves a schedule starting at `startDate` and enters its occurrences due by `today` approved
     * (the user just confirmed them). With `firstTransactionId`, that row is occurrence 0.
     */
    async createSchedule(input: ScheduleInput, today: string = localToday()): Promise<ScheduledTransaction> {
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
        if (fields.transferAccountId === null) fields.payeeId = await payeeIdFor(tx, input.payeeName);
        let s = await tx.upsert<ScheduledTransaction>('scheduled_transactions', {
          ...fields,
          anchorDay: anchorOf(fields.startDate),
          enteredCount: 0,
          nextDate: fields.startDate,
        });
        if (input.firstTransactionId) {
          const first = await must<Transaction>(tx, 'transactions', input.firstTransactionId, 'Transaction');
          const peer = first.transferPeerId ? await tx.get<Transaction>('transactions', first.transferPeerId) : null;
          for (const row of peer ? [first, peer] : [first])
            await tx.upsert<Transaction>('transactions', { ...editable(row), scheduleId: s.id });
          s = await saveCounts(tx, s, 1);
        }
        return (await catchUp(tx, s, today, true)).schedule;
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
     * deleted or closed, category deleted) is logged and left due, and the rest still run.
     */
    async autoEnterDue(today: string = localToday()): Promise<number> {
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
          console.warn('Could not enter scheduled', listed.id, e);
        }
      }
      return total;
    },
  };
}
