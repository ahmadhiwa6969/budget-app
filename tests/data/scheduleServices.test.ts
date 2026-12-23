import Database from 'better-sqlite3';
import { drizzle } from 'drizzle-orm/better-sqlite3';
import { migrate } from 'drizzle-orm/better-sqlite3/migrator';
import type { Repository } from '../../src/data/repository';
import type { ScheduleInput } from '../../src/data/scheduleServices';
import { createServices } from '../../src/data/services';
import { createSqliteRepository } from '../../src/data/sqliteRepository';
import type { CurrencyCode } from '../../src/domain/currency';
import { occurrenceId } from '../../src/domain/schedule';
import type { Account, Category, Payee, ScheduledTransaction, Transaction } from '../../src/domain/types';

const TODAY = '2026-12-14';
const RATES: Partial<Record<CurrencyCode, number>> = { IQD: 1000, USD: 1_310_000 };

function setup() {
  const db = drizzle(new Database(':memory:'));
  migrate(db, { migrationsFolder: './drizzle' });
  const repo = createSqliteRepository(db, 'b1');
  const svc = createServices(repo, (c) => RATES[c] as number);
  return { repo, svc };
}

async function seeded() {
  const ctx = setup();
  await ctx.svc.seedBudget('Home', ['Groceries', 'Rent']);
  const cats = await ctx.repo.list<Category>('categories');
  const rent = cats.find((c) => c.name === 'Rent')!.id;
  const cash = await ctx.svc.createAccount({ name: 'Cash', type: 'cash', currency: 'IQD', startingBalance: 0 });
  const bank = await ctx.svc.createAccount({ name: 'Bank', type: 'card', currency: 'IQD', startingBalance: 0 });
  const usd = await ctx.svc.createAccount({ name: 'Dollars', type: 'cash', currency: 'USD', startingBalance: 0 });
  const base: ScheduleInput = {
    accountId: cash.id,
    categoryId: rent,
    payeeName: 'Landlord',
    name: 'Rent',
    amount: -400_000,
    rule: { freq: 'month', every: 1 },
    startDate: TODAY,
    remind: true,
  };
  return { ...ctx, rent, cash, bank, usd, base };
}

const scheduled = async (repo: Repository, scheduleId: string) =>
  (await repo.list<Transaction>('transactions', { scheduleId })).sort((a, b) => (a.date < b.date ? -1 : 1));
const sched = async (repo: Repository, id: string) => (await repo.get<ScheduledTransaction>('scheduled_transactions', id))!;

describe('createSchedule', () => {
  test('createSchedule dated today enters it approved with the occurrence id', async () => {
    const { repo, svc, base, cash, rent } = await seeded();
    const s = await svc.createSchedule(base, TODAY);
    expect(s).toMatchObject({ enteredCount: 1, nextDate: '2027-01-14', anchorDay: 14, startDate: TODAY, remind: true });
    const payee = (await repo.list<Payee>('payees')).find((p) => p.name === 'Landlord')!;
    expect(s.payeeId).toBe(payee.id);
    const rows = await scheduled(repo, s.id);
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({
      id: occurrenceId(s.id, TODAY),
      scheduleId: s.id,
      approved: true,
      date: TODAY,
      accountId: cash.id,
      categoryId: rent,
      payeeId: payee.id,
      amount: -400_000,
      name: 'Rent',
      kind: 'normal',
    });
  });

  test('createSchedule in the future creates no transaction', async () => {
    const { repo, svc, base } = await seeded();
    const s = await svc.createSchedule({ ...base, startDate: '2027-01-31' }, TODAY);
    expect(s).toMatchObject({ enteredCount: 0, nextDate: '2027-01-31', anchorDay: 31 });
    expect(await scheduled(repo, s.id)).toEqual([]);
  });

  test('createSchedule with firstTransactionId links that row and starts at index 1', async () => {
    const { repo, svc, base, cash, rent } = await seeded();
    const t = await svc.addTransaction({ accountId: cash.id, date: TODAY, amount: -400_000, categoryId: rent });
    const s = await svc.createSchedule({ ...base, firstTransactionId: t.id }, TODAY);
    expect(s).toMatchObject({ enteredCount: 1, nextDate: '2027-01-14' });
    const rows = await scheduled(repo, s.id);
    expect(rows.map((r) => r.id)).toEqual([t.id]);
    expect(rows[0].approved).toBe(true);
  });

  test('createSchedule with firstTransactionId of a transfer links both legs', async () => {
    const { repo, svc, cash, bank } = await seeded();
    const [from, to] = await svc.addTransfer({ fromAccountId: cash.id, toAccountId: bank.id, amount: 1000, date: TODAY });
    const s = await svc.createSchedule(
      { accountId: cash.id, transferAccountId: bank.id, amount: -1000, rule: { freq: 'week', every: 1 }, startDate: TODAY, remind: false, firstTransactionId: to.id },
      TODAY,
    );
    expect((await scheduled(repo, s.id)).map((r) => r.id).sort()).toEqual([from.id, to.id].sort());
    expect(s.enteredCount).toBe(1);
  });

  test('either leg of a transfer leads to the same schedule', async () => {
    const { repo, svc, cash, bank } = await seeded();
    const [from, to] = await svc.addTransfer({ fromAccountId: cash.id, toAccountId: bank.id, amount: 1000, date: TODAY });
    const input: ScheduleInput = {
      accountId: cash.id, transferAccountId: bank.id, amount: -1000, rule: { freq: 'week', every: 1 }, startDate: TODAY, remind: false,
    };
    const one = await svc.createSchedule({ ...input, firstTransactionId: from.id }, TODAY);
    const two = await svc.createSchedule({ ...input, firstTransactionId: to.id }, TODAY);
    expect(two.id).toBe(one.id);
    expect(await repo.list('scheduled_transactions')).toHaveLength(1);
    expect((await scheduled(repo, one.id)).map((r) => r.id).sort()).toEqual([from.id, to.id].sort());
  });

  test('scheduling the same row again keeps a schedule that has moved on, and enters nothing twice', async () => {
    const { repo, svc, base, cash, rent } = await seeded();
    const t = await svc.addTransaction({ accountId: cash.id, date: TODAY, amount: -400_000, categoryId: rent });
    const input = { ...base, firstTransactionId: t.id };
    const s = await svc.createSchedule(input, TODAY);
    expect(await svc.autoEnterDue('2027-01-14')).toBe(1);

    const again = await svc.createSchedule({ ...input, amount: -450_000 }, '2027-01-14');
    expect(again).toMatchObject({ id: s.id, amount: -450_000, enteredCount: 2, nextDate: '2027-02-14' });
    // Another rhythm does not restart it from the first row.
    const weekly = await svc.createSchedule({ ...input, rule: { freq: 'week', every: 1 } }, '2027-01-14');
    expect(weekly).toMatchObject({ id: s.id, rule: { freq: 'month', every: 1 }, enteredCount: 2, nextDate: '2027-02-14' });
    expect((await scheduled(repo, s.id)).map((r) => r.date)).toEqual([TODAY, '2027-01-14']);
    expect(await repo.list('scheduled_transactions')).toHaveLength(1);
  });

  test('scheduling the same row again keeps a schedule re-anchored to a later start', async () => {
    const { repo, svc, base, cash, rent } = await seeded();
    const t = await svc.addTransaction({ accountId: cash.id, date: TODAY, amount: -400_000, categoryId: rent });
    const s = await svc.createSchedule({ ...base, firstTransactionId: t.id }, TODAY);
    const moved = await svc.updateSchedule(s.id, { rule: { freq: 'week', every: 1 }, startDate: '2027-01-02' }, TODAY);
    expect(moved).toMatchObject({ enteredCount: 0, nextDate: '2027-01-02' });
    expect(await svc.createSchedule({ ...base, firstTransactionId: t.id }, TODAY)).toMatchObject({
      id: s.id, rule: { freq: 'week', every: 1 }, startDate: '2027-01-02', enteredCount: 0, nextDate: '2027-01-02',
    });
    // Once it has entered a row, a count of 1 is not mistaken for a new schedule either.
    expect(await svc.autoEnterDue('2027-01-02')).toBe(1);
    expect(await svc.createSchedule({ ...base, firstTransactionId: t.id }, '2027-01-02')).toMatchObject({
      startDate: '2027-01-02', enteredCount: 1, nextDate: '2027-01-09',
    });
    expect((await scheduled(repo, s.id)).map((r) => r.date)).toEqual([TODAY, '2027-01-02']);
  });

  test('scheduling a row again after its schedule was deleted uses a new id', async () => {
    const { repo, svc, base, cash, rent } = await seeded();
    const t = await svc.addTransaction({ accountId: cash.id, date: TODAY, amount: -400_000, categoryId: rent });
    const input = { ...base, firstTransactionId: t.id };
    const ids = new Set<string>();
    for (let i = 0; i < 3; i++) {
      const s = await svc.createSchedule(input, TODAY);
      expect(s).toMatchObject({ enteredCount: 1, nextDate: '2027-01-14' });
      // A repeat of the save still finds the live one.
      expect((await svc.createSchedule(input, TODAY)).id).toBe(s.id);
      ids.add(s.id);
      if (i < 2) await svc.deleteSchedule(s.id);
    }
    expect(ids.size).toBe(3);
    const live = await repo.list<ScheduledTransaction>('scheduled_transactions');
    expect(live).toHaveLength(1);
    expect((await scheduled(repo, live[0].id)).map((r) => r.id)).toEqual([t.id]);
  });

  test('a month-end first row keeps its day after a short month', async () => {
    const { svc, base, cash, rent } = await seeded();
    const t = await svc.addTransaction({ accountId: cash.id, date: '2027-01-31', amount: -400_000, categoryId: rent });
    const s = await svc.createSchedule({ ...base, startDate: '2027-01-31', firstTransactionId: t.id }, '2027-01-31');
    expect(s).toMatchObject({ enteredCount: 1, nextDate: '2027-02-28', anchorDay: 31 });
    expect(await svc.skipNext(s.id)).toMatchObject({ enteredCount: 2, nextDate: '2027-03-31' });
  });

  describe('on the web, where each write commits on its own', () => {
    /** The seeded budget over a repository whose transaction() is not atomic (as supabaseRepository's). */
    async function web() {
      const ctx = await seeded();
      let failing = false;
      const repo: Repository = {
        ...ctx.repo,
        transaction: (fn) => fn(repo),
        upsert: async (table, row) => {
          if (failing && table === 'transactions') {
            failing = false;
            throw new TypeError('Failed to fetch');
          }
          return ctx.repo.upsert(table, row);
        },
      };
      const svc = createServices(repo, (c) => RATES[c] as number);
      const bill = await svc.addTransaction({
        accountId: ctx.cash.id, date: '2026-12-05', amount: -35_000, categoryId: ctx.rent, payeeName: 'Earthlink',
      });
      const input: ScheduleInput = {
        ...ctx.base, payeeName: 'Earthlink', name: null, amount: -35_000, startDate: bill.date, firstTransactionId: bill.id,
      };
      const failNextTransactionWrite = () => (failing = true);
      const payments = async () => (await repo.list<Transaction>('transactions', { amount: -35_000 })).map((t) => t.date).sort();
      return { repo, svc, bill, input, failNextTransactionWrite, payments };
    }

    test('a save that fails part-way and is saved again leaves one schedule and one payment a month', async () => {
      const { repo, svc, bill, input, failNextTransactionWrite, payments } = await web();
      failNextTransactionWrite();
      await expect(svc.createSchedule(input, TODAY)).rejects.toThrow('Failed to fetch');
      // The half-saved schedule is not due: the bill already recorded is not entered again.
      expect(await svc.autoEnterDue(TODAY)).toBe(0);
      expect(await payments()).toEqual(['2026-12-05']);

      const s = await svc.createSchedule(input, TODAY);
      expect(await repo.list('scheduled_transactions')).toEqual([s]);
      expect(s).toMatchObject({ enteredCount: 1, nextDate: '2027-01-05' });
      expect((await repo.get<Transaction>('transactions', bill.id))!.scheduleId).toBe(s.id);
      await svc.autoEnterDue(TODAY);
      await svc.autoEnterDue('2027-01-05');
      expect(await payments()).toEqual(['2026-12-05', '2027-01-05']);
    });

    test('saving again with another rhythm applies it', async () => {
      const { repo, svc, input, failNextTransactionWrite } = await web();
      failNextTransactionWrite();
      await expect(svc.createSchedule(input, TODAY)).rejects.toThrow('Failed to fetch');
      const s = await svc.createSchedule({ ...input, rule: { freq: 'year', every: 1 } }, TODAY);
      expect(s).toMatchObject({ rule: { freq: 'year', every: 1 }, enteredCount: 1, nextDate: '2027-12-05' });
      expect(await repo.list('scheduled_transactions')).toHaveLength(1);
    });
  });

  test('transfer schedule writes both legs with deterministic linked ids', async () => {
    const { repo, svc, cash, bank } = await seeded();
    const s = await svc.createSchedule(
      { accountId: cash.id, transferAccountId: bank.id, amount: -50_000, rule: { freq: 'month', every: 1 }, startDate: TODAY, remind: false },
      TODAY,
    );
    expect(s).toMatchObject({ amount: -50_000, transferAccountId: bank.id, enteredCount: 1 });
    const fromId = occurrenceId(s.id, TODAY);
    const toId = occurrenceId(s.id, TODAY, 'to');
    const from = (await repo.get<Transaction>('transactions', fromId))!;
    const to = (await repo.get<Transaction>('transactions', toId))!;
    expect(from).toMatchObject({ kind: 'transfer', accountId: cash.id, amount: -50_000, transferPeerId: toId, scheduleId: s.id, approved: true });
    expect(to).toMatchObject({ kind: 'transfer', accountId: bank.id, amount: 50_000, transferPeerId: fromId, scheduleId: s.id, approved: true });
    // No fee row.
    expect(await scheduled(repo, s.id)).toHaveLength(2);
    expect(await repo.list<Transaction>('transactions', { date: TODAY, kind: 'normal' })).toEqual([]);
  });

  test('refuses invalid schedules', async () => {
    const { svc, base, cash, usd, bank } = await seeded();
    await expect(
      svc.createSchedule({ ...base, accountId: cash.id, transferAccountId: usd.id, categoryId: null }, TODAY),
    ).rejects.toThrow('Repeating transfers need two accounts in the same currency');
    await expect(svc.createSchedule({ ...base, rule: { freq: 'month', every: 0 } }, TODAY)).rejects.toThrow('Invalid repeat');
    await expect(svc.createSchedule({ ...base, endDate: '2026-12-13' }, TODAY)).rejects.toThrow(
      'The end date cannot be before the first date',
    );
    await expect(svc.createSchedule({ ...base, maxCount: 0 }, TODAY)).rejects.toThrow('Repeat count must be at least 1');
    await expect(svc.createSchedule({ ...base, amount: 0 }, TODAY)).rejects.toThrow('Amount cannot be zero');
    await expect(svc.createSchedule({ ...base, startDate: '14/12/2026' }, TODAY)).rejects.toThrow(/Invalid date/);
    await expect(svc.createSchedule({ ...base, accountId: 'nope' }, TODAY)).rejects.toThrow(/Account not found/);
    await expect(
      svc.createSchedule({ ...base, transferAccountId: cash.id, categoryId: null }, TODAY),
    ).rejects.toThrow('Cannot transfer to the same account');
    await expect(
      svc.createSchedule({ ...base, transferAccountId: bank.id, amount: 1000, categoryId: null }, TODAY),
    ).rejects.toThrow('A repeating transfer amount must be negative (money leaving the first account)');
  });
});

describe('autoEnterDue', () => {
  async function weekly() {
    const ctx = await seeded();
    const s = await ctx.svc.createSchedule(
      { ...ctx.base, rule: { freq: 'week', every: 1 }, startDate: '2026-12-01' },
      TODAY,
    );
    return { ...ctx, s };
  }

  test('autoEnterDue enters due occurrences unapproved and is idempotent', async () => {
    const { repo, svc, s } = await weekly();
    expect(s).toMatchObject({ enteredCount: 2, nextDate: '2026-12-15' });
    const created = await scheduled(repo, s.id);
    expect(created.map((t) => [t.date, t.approved])).toEqual([
      ['2026-12-01', true],
      ['2026-12-08', true],
    ]);
    expect(await svc.autoEnterDue('2026-12-22')).toBe(2);
    const rows = await scheduled(repo, s.id);
    expect(rows.map((t) => [t.id, t.date, t.approved])).toEqual([
      [occurrenceId(s.id, '2026-12-01'), '2026-12-01', true],
      [occurrenceId(s.id, '2026-12-08'), '2026-12-08', true],
      [occurrenceId(s.id, '2026-12-15'), '2026-12-15', false],
      [occurrenceId(s.id, '2026-12-22'), '2026-12-22', false],
    ]);
    expect(await sched(repo, s.id)).toMatchObject({ enteredCount: 4, nextDate: '2026-12-29' });
    const count = (await repo.list<Transaction>('transactions')).length;
    expect(await svc.autoEnterDue('2026-12-22')).toBe(0);
    expect(await repo.list<Transaction>('transactions')).toHaveLength(count);
  });

  test('autoEnterDue never rewrites an occurrence row that exists, even soft-deleted', async () => {
    const { repo, svc, s } = await weekly();
    await svc.autoEnterDue('2026-12-22');
    const id15 = occurrenceId(s.id, '2026-12-15');
    const id22 = occurrenceId(s.id, '2026-12-22');
    await svc.deleteTransaction(id22);
    await svc.updateTransaction(id15, { amount: -123_000 });
    // A stale copy of the schedule (e.g. pulled from a device that had not entered these yet).
    const current = await sched(repo, s.id);
    const { budgetId: _b, updatedAt: _u, deleted: _d, ...rest } = current;
    await repo.upsert<ScheduledTransaction>('scheduled_transactions', { ...rest, enteredCount: 2, nextDate: '2026-12-15' });

    expect(await svc.autoEnterDue('2026-12-22')).toBe(0);
    expect(await repo.getIncludingDeleted<Transaction>('transactions', id22)).toMatchObject({ deleted: true });
    expect(await repo.get<Transaction>('transactions', id22)).toBeNull();
    expect((await repo.get<Transaction>('transactions', id15))!.amount).toBe(-123_000);
    expect(await sched(repo, s.id)).toMatchObject({ enteredCount: 4, nextDate: '2026-12-29' });
  });

  test('autoEnterDue skips a schedule whose account is gone and enters the others', async () => {
    const { repo, svc, base, cash, bank } = await seeded();
    const good = await svc.createSchedule({ ...base, startDate: '2026-12-20' }, TODAY);
    const broken = await svc.createSchedule({ ...base, accountId: bank.id, startDate: '2026-12-20' }, TODAY);
    await repo.softDelete('accounts', bank.id);
    const warn = jest.spyOn(console, 'warn').mockImplementation(() => {});
    try {
      expect(await svc.autoEnterDue('2026-12-20')).toBe(1);
      expect(warn).toHaveBeenCalledWith('Could not enter scheduled', broken.id, expect.any(Error));
    } finally {
      warn.mockRestore();
    }
    expect(await sched(repo, broken.id)).toMatchObject({ enteredCount: 0, nextDate: '2026-12-20' });
    expect(await scheduled(repo, broken.id)).toEqual([]);
    expect(await sched(repo, good.id)).toMatchObject({ enteredCount: 1, nextDate: '2027-01-20' });
    expect((await scheduled(repo, good.id)).map((t) => [t.accountId, t.approved])).toEqual([[cash.id, false]]);
  });

  test('autoEnterDue skips a schedule whose account is closed or category deleted', async () => {
    const { repo, svc, base, bank, rent } = await seeded();
    const closed = await svc.createSchedule({ ...base, accountId: bank.id, categoryId: null, startDate: '2026-12-20' }, TODAY);
    const noCategory = await svc.createSchedule({ ...base, startDate: '2026-12-20' }, TODAY);
    const b = (await repo.get<Account>('accounts', bank.id))!;
    const { budgetId: _b, updatedAt: _u, deleted: _d, ...rest } = b;
    await repo.upsert<Account>('accounts', { ...rest, closed: true });
    await repo.softDelete('categories', rent);
    const warn = jest.spyOn(console, 'warn').mockImplementation(() => {});
    try {
      expect(await svc.autoEnterDue('2026-12-20')).toBe(0);
      expect(warn).toHaveBeenCalledTimes(2);
    } finally {
      warn.mockRestore();
    }
    expect(await sched(repo, closed.id)).toMatchObject({ nextDate: '2026-12-20' });
    expect(await sched(repo, noCategory.id)).toMatchObject({ nextDate: '2026-12-20' });
  });

  test('autoEnterDue counts a transfer once', async () => {
    const { repo, svc, cash, bank } = await seeded();
    const s = await svc.createSchedule(
      { accountId: cash.id, transferAccountId: bank.id, amount: -1000, rule: { freq: 'week', every: 1 }, startDate: '2026-12-20', remind: false },
      TODAY,
    );
    expect(await svc.autoEnterDue('2026-12-20')).toBe(1);
    const rows = await scheduled(repo, s.id);
    expect(rows).toHaveLength(2);
    expect(rows.every((r) => !r.approved)).toBe(true);
  });

  test('two devices produce the same ids', async () => {
    const a = await seeded();
    const s = await a.svc.createSchedule({ ...a.base, rule: { freq: 'week', every: 1 }, startDate: '2026-12-15' }, TODAY);
    const b = setup();
    // Device b holds the same budget rows (same ids), as after a sync.
    for (const table of ['budgets', 'accounts', 'category_groups', 'categories', 'payees', 'scheduled_transactions'] as const) {
      for (const row of await a.repo.list<any>(table)) {
        const { budgetId: _b, updatedAt: _u, deleted: _d, ...rest } = row;
        await b.repo.upsert(table, rest);
      }
    }
    expect(await a.svc.autoEnterDue('2026-12-22')).toBe(2);
    expect(await b.svc.autoEnterDue('2026-12-22')).toBe(2);
    const ids = async (repo: Repository) => (await scheduled(repo, s.id)).map((t) => t.id);
    expect(await ids(b.repo)).toEqual(await ids(a.repo));
    expect(await ids(a.repo)).toEqual([occurrenceId(s.id, '2026-12-15'), occurrenceId(s.id, '2026-12-22')]);
  });
});

describe('schedule edits', () => {
  test('skipNext advances without a transaction; max count finishes the schedule', async () => {
    const { repo, svc, base } = await seeded();
    const s = await svc.createSchedule({ ...base, startDate: '2027-01-14', maxCount: 2 }, TODAY);
    const one = await svc.skipNext(s.id);
    expect(one).toMatchObject({ enteredCount: 1, nextDate: '2027-02-14' });
    const two = await svc.skipNext(s.id);
    expect(two).toMatchObject({ enteredCount: 2, nextDate: null });
    expect(await scheduled(repo, s.id)).toEqual([]);
    await expect(svc.skipNext(s.id)).rejects.toThrow('This schedule has finished');
  });

  test('enterNow dates the row today, ids it by the scheduled date, approved', async () => {
    const { repo, svc, base } = await seeded();
    const s = await svc.createSchedule({ ...base, startDate: '2027-01-14' }, TODAY);
    const after = await svc.enterNow(s.id, TODAY);
    expect(after).toMatchObject({ enteredCount: 1, nextDate: '2027-02-14' });
    const rows = await scheduled(repo, s.id);
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({ id: occurrenceId(s.id, '2027-01-14'), date: TODAY, approved: true });
  });

  test('updateSchedule changing the rule re-anchors at nextDate with the remaining count', async () => {
    const { repo, svc, base } = await seeded();
    const s = await svc.createSchedule({ ...base, startDate: '2026-11-14', maxCount: 6 }, TODAY);
    expect(s).toMatchObject({ enteredCount: 2, nextDate: '2027-01-14' });
    const u = await svc.updateSchedule(s.id, { rule: { freq: 'week', every: 2 } }, TODAY);
    expect(u).toMatchObject({
      startDate: '2027-01-14',
      anchorDay: 14,
      enteredCount: 0,
      maxCount: 4,
      nextDate: '2027-01-14',
      rule: { freq: 'week', every: 2 },
    });
    expect(await scheduled(repo, s.id)).toHaveLength(2);
  });

  test('updateSchedule from the full form re-anchors on a rule change without back-filling', async () => {
    const { repo, svc, base } = await seeded();
    const s = await svc.createSchedule({ ...base, startDate: '2026-11-14', maxCount: 6 }, TODAY);
    expect(s).toMatchObject({ enteredCount: 2, nextDate: '2027-01-14' });
    // Every field as the edit form sends it; only the rule differs from the stored schedule.
    const u = await svc.updateSchedule(
      s.id,
      {
        accountId: s.accountId,
        transferAccountId: null,
        categoryId: s.categoryId,
        payeeName: 'Landlord',
        name: 'Rent',
        amount: s.amount,
        rule: { freq: 'week', every: 2 },
        startDate: '2026-11-14',
        endDate: null,
        maxCount: 6,
        remind: true,
      },
      TODAY,
    );
    expect(u).toMatchObject({ startDate: '2027-01-14', enteredCount: 0, maxCount: 4, nextDate: '2027-01-14' });
    const rows = await scheduled(repo, s.id);
    expect(rows.map((t) => t.date)).toEqual(['2026-11-14', '2026-12-14']);
  });

  test('updateSchedule from the full form with nothing changed keeps the schedule as is', async () => {
    const { repo, svc, base } = await seeded();
    const s = await svc.createSchedule({ ...base, startDate: '2026-11-14', maxCount: 6 }, TODAY);
    const { firstTransactionId: _f, ...form } = { ...base, startDate: '2026-11-14', maxCount: 6, endDate: null };
    const u = await svc.updateSchedule(s.id, form, TODAY);
    expect(u).toMatchObject({ startDate: '2026-11-14', enteredCount: 2, maxCount: 6, nextDate: '2027-01-14' });
    expect(await scheduled(repo, s.id)).toHaveLength(2);
  });

  test('updateSchedule of name/amount keeps counting', async () => {
    const { repo, svc, base } = await seeded();
    const s = await svc.createSchedule({ ...base, startDate: '2026-11-14' }, TODAY);
    const u = await svc.updateSchedule(s.id, { name: 'Flat rent', amount: -450_000, payeeName: 'New landlord' }, TODAY);
    const payee = (await repo.list<Payee>('payees')).find((p) => p.name === 'New landlord')!;
    expect(u).toMatchObject({ name: 'Flat rent', amount: -450_000, startDate: '2026-11-14', enteredCount: 2, nextDate: '2027-01-14', payeeId: payee.id });
    // Already entered rows are not changed.
    expect((await scheduled(repo, s.id)).map((t) => t.amount)).toEqual([-400_000, -400_000]);
  });

  test('updateSchedule changing the ends can finish or revive a schedule', async () => {
    const { svc, base } = await seeded();
    const s = await svc.createSchedule({ ...base, startDate: '2026-11-14' }, TODAY);
    expect(await svc.updateSchedule(s.id, { maxCount: 2 }, TODAY)).toMatchObject({ enteredCount: 2, nextDate: null });
    expect(await svc.updateSchedule(s.id, { maxCount: null }, TODAY)).toMatchObject({ enteredCount: 2, nextDate: '2027-01-14' });
    await expect(svc.updateSchedule(s.id, { endDate: '2026-01-01' }, TODAY)).rejects.toThrow(
      'The end date cannot be before the first date',
    );
  });

  test('deleteSchedule leaves entered transactions', async () => {
    const { repo, svc, base } = await seeded();
    const s = await svc.createSchedule(base, TODAY);
    await svc.deleteSchedule(s.id);
    expect(await repo.get('scheduled_transactions', s.id)).toBeNull();
    expect(await scheduled(repo, s.id)).toHaveLength(1);
    expect(await svc.autoEnterDue('2027-03-01')).toBe(0);
  });
});

describe('transaction writers', () => {
  test('approveTransaction approves both legs of a transfer', async () => {
    const { repo, svc, cash, bank } = await seeded();
    const [from, to] = await svc.addTransfer({
      fromAccountId: cash.id,
      toAccountId: bank.id,
      amount: 1000,
      date: TODAY,
      approved: false,
    });
    expect([from.approved, to.approved]).toEqual([false, false]);
    await svc.approveTransaction(to.id);
    expect((await repo.get<Transaction>('transactions', from.id))!.approved).toBe(true);
    expect((await repo.get<Transaction>('transactions', to.id))!.approved).toBe(true);
  });

  test('approveTransaction works on a reconciled row', async () => {
    const { repo, svc, cash } = await seeded();
    const t = await svc.addTransaction({ accountId: cash.id, date: TODAY, amount: -5, approved: false });
    await svc.updateTransaction(t.id, { cleared: 'reconciled' });
    await svc.approveTransaction(t.id);
    expect((await repo.get<Transaction>('transactions', t.id))!).toMatchObject({ approved: true, cleared: 'reconciled' });
  });

  test('addTransfer takes a peer id and schedule id', async () => {
    const { svc, cash, bank } = await seeded();
    const [from, to] = await svc.addTransfer({
      id: '01900000-0000-7000-8000-0000000000f1',
      peerId: '01900000-0000-7000-8000-0000000000f2',
      fromAccountId: cash.id,
      toAccountId: bank.id,
      amount: 1000,
      date: TODAY,
      scheduleId: 's1',
    });
    expect([from.id, to.id]).toEqual(['01900000-0000-7000-8000-0000000000f1', '01900000-0000-7000-8000-0000000000f2']);
    expect([from.transferPeerId, to.transferPeerId]).toEqual([to.id, from.id]);
    expect([from.scheduleId, to.scheduleId]).toEqual(['s1', 's1']);
  });
});

describe('reference rewrites keep schedules working', () => {
  test('merging a category moves its schedules, and auto-enter uses the replacement', async () => {
    const { repo, svc, base, rent } = await seeded();
    const groceries = (await repo.list<Category>('categories')).find((c) => c.name === 'Groceries')!.id;
    const s = await svc.createSchedule(base, TODAY);
    await svc.mergeCategories(rent, groceries);
    expect(await sched(repo, s.id)).toMatchObject({ categoryId: groceries });
    expect(await svc.autoEnterDue('2027-01-14')).toBe(1);
    const rows = await scheduled(repo, s.id);
    expect(rows.map((t) => [t.date, t.categoryId])).toEqual([
      [TODAY, groceries],
      ['2027-01-14', groceries],
    ]);
  });

  test('deleting a category with a replacement moves its schedules', async () => {
    const { repo, svc, base, rent } = await seeded();
    const groceries = (await repo.list<Category>('categories')).find((c) => c.name === 'Groceries')!.id;
    const s = await svc.createSchedule({ ...base, startDate: '2027-01-01' }, TODAY);
    await svc.deleteCategory(rent, groceries);
    expect(await sched(repo, s.id)).toMatchObject({ categoryId: groceries });
  });
});

describe('schedule errors shown to the user', () => {
  test('Enter now on a closed account names the account, not its id', async () => {
    const { repo, svc, base, bank } = await seeded();
    const s = await svc.createSchedule({ ...base, accountId: bank.id, startDate: '2026-12-20' }, TODAY);
    const b = (await repo.get<Account>('accounts', bank.id))!;
    const { budgetId: _b, updatedAt: _u, deleted: _d, ...rest } = b;
    await repo.upsert<Account>('accounts', { ...rest, closed: true });
    const err = await svc.enterNow(s.id, TODAY).catch((e: Error) => e);
    expect((err as Error).message).toBe('Bank is closed. Reopen it or pick another account for this schedule.');
  });

  test('Enter now with a deleted category says so in plain words, without the id', async () => {
    const { repo, svc, base, rent } = await seeded();
    const s = await svc.createSchedule({ ...base, startDate: '2026-12-20' }, TODAY);
    await repo.softDelete('categories', rent);
    const err = await svc.enterNow(s.id, TODAY).catch((e: Error) => e);
    expect((err as Error).message).toBe("This schedule's category was deleted. Pick another.");
    expect((err as Error).message).not.toContain(rent);
  });

  test('Enter now with a deleted account says so in plain words, without the id', async () => {
    const { repo, svc, base, bank } = await seeded();
    const s = await svc.createSchedule({ ...base, accountId: bank.id, startDate: '2026-12-20' }, TODAY);
    await repo.softDelete('accounts', bank.id);
    const err = await svc.enterNow(s.id, TODAY).catch((e: Error) => e);
    expect((err as Error).message).toBe("This schedule's account was deleted. Pick another.");
  });

  test('a missing row is reported without its id', async () => {
    const { svc } = await seeded();
    const err = await svc.skipNext('0190abcd-missing').catch((e: Error) => e);
    expect((err as Error).message).toBe('Schedule not found');
  });
});

describe('enterBill (the occurrence that a captured message is)', () => {
  const enter = (svc: ReturnType<typeof createServices>, id: string, due: string, date: string) =>
    svc.inTransaction((_tx, write) => write.enterBill(id, due, date));

  test('enters that occurrence on the payment date, approved; repeated, it only returns it', async () => {
    const { repo, svc, base } = await seeded();
    const s = await svc.createSchedule({ ...base, startDate: '2027-01-14' }, TODAY);
    const first = await enter(svc, s.id, '2027-01-14', '2027-01-12');
    expect(first).toMatchObject({ id: occurrenceId(s.id, '2027-01-14'), date: '2027-01-12', approved: true, scheduleId: s.id, amount: -400_000 });
    expect(await enter(svc, s.id, '2027-01-14', '2027-01-13')).toEqual(first);
    expect(await sched(repo, s.id)).toMatchObject({ enteredCount: 1, nextDate: '2027-02-14' });
    expect(await scheduled(repo, s.id)).toHaveLength(1);
  });

  test('refuses another occurrence than the next, and one that was entered and deleted', async () => {
    const { repo, svc, base } = await seeded();
    const s = await svc.createSchedule({ ...base, startDate: '2027-01-14' }, TODAY);
    await expect(enter(svc, s.id, '2027-02-14', TODAY)).rejects.toThrow('The next date of this bill has changed.');
    const row = await enter(svc, s.id, '2027-01-14', TODAY);
    await svc.deleteTransaction(row.id);
    await expect(enter(svc, s.id, '2027-01-14', TODAY)).rejects.toThrow('This bill was already entered, and then deleted.');
    expect(await scheduled(repo, s.id)).toHaveLength(0);
    expect(await sched(repo, s.id)).toMatchObject({ nextDate: '2027-02-14' });
  });
});
