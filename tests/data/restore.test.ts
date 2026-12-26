/**
 * @jest-environment node
 */
import Database from 'better-sqlite3';
import { drizzle } from 'drizzle-orm/better-sqlite3';
import { mkdtempSync, rmSync } from 'fs';
import { tmpdir } from 'os';
import { join } from 'path';
import { captureStore } from '../../src/data/captureStore';
import { ALL_TABLES } from '../../src/data/repository';
import { BudgetChanged, readBudget, replaceBudget, sameBudget, settleBackup } from '../../src/data/restore';
import { createServices } from '../../src/data/services';
import { applyRemote, createSqliteRepository, type Db, readOutbox } from '../../src/data/sqliteRepository';
import { type BackupRows, readBackup, remapBackup } from '../../src/domain/backup';
import { occurrenceId } from '../../src/domain/schedule';
import type { Assignment, Budget, Category, Payee, ScheduledTransaction, Transaction } from '../../src/domain/types';
import { exportJson } from '../../src/platform/export';
import { item } from '../support/capture';
import { BUDGET, emptyBudget, fullBudget, NOW, OTHER_BUDGET } from '../support/fullBudget';
import { contentOf, phone } from '../support/pgServer';

type Row = Record<string, any>;
const content = (b: { repo: { list: any } }) => contentOf((t) => b.repo.list(t));
const contentOfRows = (rows: BackupRows) => contentOf(async (t) => rows[t] as Row[]);
const restore = async (b: { db: any }, next: BackupRows, id = BUDGET) => replaceBudget(b.db, id, await readBudget(b.db, id), next);
/** A clock that stands still, as when everything happens within one millisecond. */
const at = (iso: string) => jest.spyOn(Date, 'now').mockReturnValue(Date.parse(iso));
afterEach(() => jest.restoreAllMocks());

/** The full budget, a backup of it, and then changes in every table. */
async function changed() {
  const b = await fullBudget();
  const backup = await readBackup(await exportJson(b.repo, NOW));
  const { services: s, repo, ids } = b;
  const list = <T,>(t: any) => repo.list<T>(t);
  await repo.upsert<Budget>('budgets', { name: 'Renamed', baseCurrency: 'IQD' });
  await s.addTransaction({ accountId: ids.cash, date: '2026-12-23', amount: -99, payeeName: 'New shop', categoryId: ids.fuel });
  await s.deleteTransaction(ids.shop, { force: true });
  await s.replaceSplits(ids.split, { amount: -4_00, splits: [{ categoryId: ids.fuel, amount: -1_00 }, { categoryId: ids.groceries, amount: -3_00 }], force: true });
  await s.mergeCategories(ids.fuel, ids.groceries);
  await s.assign(ids.groceries, '2027-01', 5);
  const acc = await s.createAccount({ name: 'New', type: 'cash', currency: 'IQD', startingBalance: 5 });
  await s.addTransfer({ fromAccountId: acc.id, toAccountId: ids.card, amount: 3, date: '2026-12-23' });
  for (const t of ['scheduled_transactions', 'transfer_shortcuts', 'rates', 'budget_settings', 'category_groups'] as const) {
    const rows = await list<Row>(t);
    await repo.softDelete(t, rows[0].id);
    const { id: _id, ...copy } = rows[1] ?? rows[0];
    await repo.upsert(t, copy as any);
  }
  return { ...b, backup };
}

test('afterwards the live rows are exactly those of the file, in every table', async () => {
  const b = await changed();
  const before = await content(b);
  const wanted = await contentOfRows(b.backup.rows);
  for (const t of ALL_TABLES) expect([t, before[t]]).not.toEqual([t, wanted[t]]);
  await restore(b, b.backup.rows);
  expect(await content(b)).toEqual(wanted);
});

test('the backup of another budget, twice', async () => {
  const from = await changed();
  const { backup } = await remapBackup(from.backup, OTHER_BUDGET);
  const b = await emptyBudget(OTHER_BUDGET);
  await b.services.createAccount({ name: 'Mine', type: 'cash', currency: 'IQD', startingBalance: 7 });
  for (let i = 0; i < 2; i++) {
    await restore(b, backup.rows, OTHER_BUDGET);
    expect(await content(b)).toEqual(await contentOfRows(backup.rows));
  }
});

test('every row gets a time after every row that was there, and goes to the outbox', async () => {
  const b = await changed();
  // Another phone's clock was wrong: a deleted row, a live one, and one that is equal in the file.
  const future = '2031-05-05T00:00:00.000Z';
  const [equal] = await b.repo.list<Payee>('payees');
  await applyRemote(b.db, 'payees', [{ ...equal, updatedAt: '2031-04-04T00:00:00.000Z' }]);
  const gone = b.backup.rows.transactions.find((t) => t.id === b.ids.shop)!;
  await applyRemote(b.db, 'transactions', [{ ...gone, deleted: true, updatedAt: future }]);
  const before = await b.repo.list<Row>('transactions');
  await restore(b, b.backup.rows);
  const outbox = new Map((await readOutbox(b.db, 100_000)).map((e) => [`${e.table}|${e.rowId}`, e.updatedAt]));
  for (const t of ALL_TABLES)
    for (const r of await b.repo.list<Row>(t)) {
      expect(r.updatedAt > future).toBe(true);
      expect(outbox.get(`${t}|${r.id}`)).toBe(r.updatedAt);
    }
  const live = new Set((await b.repo.list<Row>('transactions')).map((r) => r.id));
  const removed = before.filter((r) => !live.has(r.id));
  expect(removed.length).toBeGreaterThan(0);
  for (const { id } of removed) {
    const row = await b.repo.getIncludingDeleted<Transaction>('transactions', id);
    expect(row).toMatchObject({ deleted: true });
    expect(row!.updatedAt > future).toBe(true);
    expect(outbox.get(`transactions|${id}`)).toBe(row!.updatedAt);
  }
  // The next edit still counts as newer.
  const [p] = await b.repo.list<Payee>('payees');
  expect((await b.repo.upsert<Payee>('payees', { ...p, name: 'x' })).updatedAt > p.updatedAt).toBe(true);
});

test('one assignment for a category and month stays one row, whatever its id was', async () => {
  const b = await emptyBudget();
  const [rent, fuel] = [await b.cat('Rent'), await b.cat('Fuel')];
  await b.services.assign(rent, '2026-12', 100);
  await b.services.assign(fuel, '2026-12', 200);
  const { rows } = await readBackup(await exportJson(b.repo, NOW));
  const [a1, a2] = await b.repo.list<Assignment>('assignments');
  // Deleted and made again under another id; and the old id now stands for another month.
  await b.repo.softDelete('assignments', a1.id);
  await b.services.assign(a1.categoryId, '2026-12', 1);
  const [again] = await b.repo.list<Assignment>('assignments', { categoryId: a1.categoryId });
  await b.repo.softDelete('assignments', a2.id);
  await b.repo.upsert<Assignment>('assignments', { id: a2.id, categoryId: a2.categoryId, month: '2027-02', amountIqd: 9 });
  await restore(b, rows);
  expect(await content(b)).toEqual(await contentOfRows(rows));
  const after = await b.repo.list<Assignment>('assignments');
  expect(after.find((a) => a.categoryId === a1.categoryId)!.id).toBe(again.id);
  // The file's id is taken by the row of another place.
  const crossed = { ...rows, assignments: [{ ...a1, id: a2.id }, { ...a2, id: again.id, month: '2027-03' }] };
  await restore(b, crossed);
  expect(await content(b)).toEqual(await contentOfRows(crossed));
});

describe('a change after the budget was read', () => {
  const refused = async (b: Awaited<ReturnType<typeof changed>>, change: () => Promise<unknown>) => {
    const seen = await readBudget(b.db, BUDGET);
    await change();
    const now = await dump(b.db);
    await expect(replaceBudget(b.db, BUDGET, seen, b.backup.rows)).rejects.toBeInstanceOf(BudgetChanged);
    expect(await dump(b.db)).toEqual(now);
  };

  test.each<[string, (b: Awaited<ReturnType<typeof changed>>) => Promise<unknown>]>([
    ['a new payment', (b) => b.services.addTransaction({ accountId: b.ids.cash, date: '2026-12-23', amount: -1 })],
    ['a deleted one', (b) => b.services.deleteTransaction(b.ids.plain, { force: true })],
    ['an edit of one value', (b) => b.services.updateTransaction(b.ids.plain, { flag: 'x', force: true })],
    ['an edit from another device, by sync', async (b) => {
      const [c] = await b.repo.list<Category>('categories');
      await applyRemote(b.db, 'categories', [{ ...c, target: { type: 'monthly', amount: 77 }, updatedAt: '2027-01-01T00:00:00.000Z' }]);
    }],
    ['a payment from a widget, through its own opening of the database', async (b) => {
      const own = drizzle((b.db as any).$client) as unknown as Db;
      await createServices(createSqliteRepository(own, BUDGET), () => 1000).addTransaction({ accountId: b.ids.cash, date: '2026-12-23', amount: -1 });
    }],
    ['an edit that was taken back', async (b) => {
      await b.services.updateTransaction(b.ids.plain, { flag: 'x', force: true });
      await b.services.updateTransaction(b.ids.plain, { flag: null, force: true });
    }],
  ])('%s cancels', async (_name, change) => {
    const b = await changed();
    await refused(b, () => change(b));
  });

  test('what is not of the budget does not cancel', async () => {
    const b = await changed();
    const seen = await readBudget(b.db, BUDGET);
    await captureStore(b.db as never).addItem(item());
    await replaceBudget(b.db as never, BUDGET, seen, b.backup.rows);
  });

  test('a write that waits for the database comes after the restore, not into the middle of it', async () => {
    const b = await changed();
    const seen = await readBudget(b.db, BUDGET);
    const done = replaceBudget(b.db, BUDGET, seen, b.backup.rows);
    const late = b.services.addTransaction({ accountId: b.ids.cash, date: '2026-12-23', amount: -1 });
    await Promise.all([done, late]);
    expect(await b.repo.list('transactions')).toHaveLength(b.backup.rows.transactions.length + 1);
  });
});

/** Everything in the database, of every table. */
async function dump(db: any) {
  const client = db.$client as InstanceType<typeof Database>;
  const names = client.prepare("select name from sqlite_master where type = 'table' order by name").all() as { name: string }[];
  return Object.fromEntries(names.map(({ name }) => [name, client.prepare(`select * from "${name}" order by 1, 2`).all()]));
}

describe('all or nothing', () => {
  /** Makes the statement with that number fail, with or without SQLite undoing the transaction itself, as on a full disk. */
  function failAt(client: any, n: number, undoes: boolean) {
    const prepare = client.prepare.bind(client);
    let count = 0;
    client.prepare = (sql: string) => {
      if (++count === n) {
        if (undoes && client.inTransaction) prepare('ROLLBACK').run();
        throw new Error('disk I/O error');
      }
      return prepare(sql);
    };
    return () => {
      client.prepare = prepare;
      return count;
    };
  }

  test.each([false, true])('a failure at any statement changes nothing (undone by SQLite: %s)', async (undoes) => {
    const b = await changed();
    const store = captureStore(b.db as never);
    const [entered] = await b.repo.list<Transaction>('transactions', { categorySource: 'captured' } as never);
    await store.addItem(item({ status: 'entered', transactionId: entered.id }));
    const small = { ...b.backup.rows };
    const before = await dump(b.db);
    const seen = await readBudget(b.db, BUDGET);
    let statements = Infinity;
    let failures = 0;
    for (let n = 1; n <= statements; n++) {
      const stop = failAt((b.db as any).$client, n, undoes);
      const failed = await replaceBudget(b.db, BUDGET, seen, small).then(() => false, () => true);
      statements = Math.min(statements, failed ? Infinity : stop());
      stop();
      if (!failed) break;
      failures++;
      expect((b.db as any).$client.inTransaction).toBe(false);
      expect(await dump(b.db)).toEqual(before);
    }
    expect(failures).toBeGreaterThan(20);
    expect(await content(b)).toEqual(await contentOfRows(small));
  });

  test('views read again after a failure, since they may have seen half of it', async () => {
    const b = await changed();
    const seen = await readBudget(b.db, BUDGET);
    const heard = new Set<string>();
    b.repo.onChange((t) => heard.add(t));
    const stop = failAt((b.db as any).$client, 40, false);
    await expect(replaceBudget(b.db, BUDGET, seen, b.backup.rows)).rejects.toThrow();
    stop();
    expect(heard).toContain('transactions');
  });

  test('a restore that does not give the rows of the file is undone', async () => {
    const b = await changed();
    const before = await dump(b.db);
    // The database makes null of a value that is missing here.
    const [p, ...rest] = b.backup.rows.payees;
    const lossy = { ...b.backup.rows, payees: [{ ...p, defaultCategoryId: undefined as never }, ...rest] };
    await expect(restore(b, lossy)).rejects.toThrow();
    expect(await dump(b.db)).toEqual(before);
  });

  test('another connection to the same file sees all of it or nothing, and can stop it but not mix with it', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'restore-'));
    try {
      const file = join(dir, 'budget.db');
      const a = await phone(null, BUDGET, () => new Database(file, { timeout: 0 }));
      await a.services.seedBudget('Home', ['Rent']);
      const cash = await a.services.createAccount({ name: 'Cash', type: 'cash', currency: 'IQD', startingBalance: 0 });
      const { rows } = await readBackup(await exportJson(a.repo, NOW));
      await a.services.addTransaction({ accountId: cash.id, date: '2026-12-01', amount: -5 });
      const widget = await phone(null, BUDGET, () => new Database(file, { timeout: 0 }));
      const before = await content(a);
      const seen = await readBudget(a.db, BUDGET);
      const other = await widget.services.addTransaction({ accountId: cash.id, date: '2026-12-02', amount: -6 });
      await expect(replaceBudget(a.db, BUDGET, seen, rows)).rejects.toBeInstanceOf(BudgetChanged);
      await widget.services.deleteTransaction(other.id);
      expect(await content(a)).toEqual(before);
      // It holds the file while the restore wants to write.
      const again = await readBudget(a.db, BUDGET);
      widget.sqlite.exec('BEGIN IMMEDIATE');
      await expect(replaceBudget(a.db, BUDGET, again, rows)).rejects.toThrow();
      widget.sqlite.exec('ROLLBACK');
      expect(await content(widget)).toEqual(before);
      await replaceBudget(a.db, BUDGET, again, rows);
      expect(await content(widget)).toEqual(await contentOfRows(rows));
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});

test('tells every view that it changed, once, after the commit', async () => {
  const b = await changed();
  const heard: string[] = [];
  let open = false;
  b.repo.onChange((t) => {
    heard.push(t);
    open ||= (b.db as any).$client.inTransaction;
  });
  await restore(b, b.backup.rows);
  expect([...heard].sort()).toEqual([...ALL_TABLES].sort());
  expect(open).toBe(false);
});

describe('schedules', () => {
  const daily = { freq: 'month', every: 1 } as const;
  /** Rent on the 1st, entered for December before the backup; January, February and March came after it. */
  async function rented() {
    const b = await emptyBudget();
    const cash = await b.services.createAccount({ name: 'Cash', type: 'cash', currency: 'IQD', startingBalance: 0 });
    const s = await b.services.createSchedule(
      { accountId: cash.id, categoryId: await b.cat('Rent'), payeeName: 'Owner', amount: -500, rule: daily, startDate: '2026-12-01', remind: true }, '2026-12-05');
    const backup = await readBackup(await exportJson(b.repo, NOW));
    const id = (date: string) => occurrenceId(s.id, date);
    await b.services.autoEnterDue('2027-02-10');
    await b.services.deleteTransaction(id('2027-02-01')); // by hand, after the backup
    await b.services.enterNow(s.id, '2027-02-10'); // March, early
    return { ...b, s, id, backup };
  }

  test('what is due since the backup is entered with the restore, to be approved, and counted', async () => {
    const b = await rented();
    const { rows, entered } = await settleBackup(b.backup.rows, '2027-02-10');
    expect(entered).toBe(2);
    await restore(b, rows);
    const live = await b.repo.list<Transaction>('transactions', { scheduleId: b.s.id });
    expect(live.map((t) => [t.date, t.approved]).sort()).toEqual([['2026-12-01', true], ['2027-01-01', false], ['2027-02-01', false]]);
    expect(await b.repo.get<ScheduledTransaction>('scheduled_transactions', b.s.id)).toMatchObject({ nextDate: '2027-03-01', enteredCount: 3 });
    expect(await b.services.autoEnterDue('2027-02-10')).toBe(0);
  });

  test('one that was entered early after the backup still comes on its day', async () => {
    const b = await rented();
    await restore(b, (await settleBackup(b.backup.rows, '2027-02-10')).rows);
    expect(await b.services.autoEnterDue('2027-03-02')).toBe(1);
    expect(await b.repo.get<Transaction>('transactions', b.id('2027-03-01'))).toMatchObject({ date: '2027-03-01', approved: false, flag: null });
    // Deleted by hand after the restore, it stays deleted.
    await b.services.deleteTransaction(b.id('2027-03-01'));
    await b.repo.upsert('scheduled_transactions', { ...(await b.repo.get<any>('scheduled_transactions', b.s.id)), enteredCount: 3, nextDate: '2027-03-01' });
    expect(await b.services.autoEnterDue('2027-03-02')).toBe(0);
  });

  test('one that was entered early can also be entered as a bill', async () => {
    const b = await rented();
    await restore(b, (await settleBackup(b.backup.rows, '2027-02-10')).rows);
    const row = await b.services.inTransaction((_tx, write) => write.enterBill(b.s.id, '2027-03-01', '2027-02-27'));
    expect(row).toMatchObject({ date: '2027-02-27', approved: true });
  });

  test('one that was entered, deleted and never restored is not entered again', async () => {
    const b = await rented();
    await b.repo.upsert('scheduled_transactions', { ...(await b.repo.get<any>('scheduled_transactions', b.s.id)), enteredCount: 1, nextDate: '2027-01-01' });
    expect(await b.services.autoEnterDue('2027-02-10')).toBe(0);
  });

  test('one that was entered early and then deleted by hand comes on its day too', async () => {
    const b = await rented();
    await b.services.deleteTransaction(b.id('2027-03-01'));
    await restore(b, (await settleBackup(b.backup.rows, '2027-02-10')).rows);
    expect(await b.services.autoEnterDue('2027-03-02')).toBe(1);
  });

  test('one deleted by hand before the backup stays deleted when the start is moved back', async () => {
    const b = await emptyBudget();
    const cash = await b.services.createAccount({ name: 'Cash', type: 'cash', currency: 'IQD', startingBalance: 0 });
    const s = await b.services.createSchedule({ accountId: cash.id, amount: -5, rule: daily, startDate: '2026-12-01', remind: false }, '2026-12-05');
    await b.services.deleteTransaction(occurrenceId(s.id, '2026-12-01'));
    await b.services.updateSchedule(s.id, { startDate: '2027-01-15' }, '2026-12-05');
    await restore(b, (await readBackup(await exportJson(b.repo, NOW))).rows);
    await b.services.updateSchedule(s.id, { startDate: '2026-12-01' }, '2026-12-05');
    expect(await b.repo.list('transactions', { scheduleId: s.id } as never)).toEqual([]);
  });

  test('one that cannot be entered is not counted and stays due', async () => {
    const b = await rented();
    const warn = jest.spyOn(console, 'warn').mockImplementation(() => {});
    const closed = { ...b.backup.rows, accounts: b.backup.rows.accounts.map((a) => ({ ...a, closed: true })) };
    const { rows, entered } = await settleBackup(closed, '2027-02-10');
    expect(entered).toBe(0);
    expect(rows.scheduled_transactions[0].nextDate).toBe('2027-01-01');
    expect(warn).not.toHaveBeenCalled(); // it would name the account
    await restore(b, rows);
    await b.repo.upsert('accounts', { ...(rows.accounts[0] as any), closed: false });
    expect(await b.services.autoEnterDue('2027-02-10')).toBe(2);
  });
});

test('settling a backup gives back the missing system categories, and changes nothing else', async () => {
  const { rows } = await readBackup(await exportJson((await fullBudget()).repo, NOW));
  const same = await settleBackup(rows, '2026-12-23');
  expect(same.rows).toEqual(rows);
  const without = { ...rows, categories: rows.categories.filter((c) => c.systemKey !== 'bank_fees') };
  const { rows: next } = await settleBackup(without, '2026-12-23');
  expect(next.categories.filter((c) => c.systemKey === 'bank_fees')).toHaveLength(1);
  expect(next.categories).toHaveLength(rows.categories.length);
});

test('captured messages: links to payments that went away are cleared, and none is entered again', async () => {
  const b = await changed();
  const store = captureStore(b.db as never);
  const kept = b.backup.rows.transactions[0].id;
  const [added] = (await b.repo.list<Transaction>('transactions')).filter((t) => !b.backup.rows.transactions.some((x) => x.id === t.id));
  const amount = { signedAmount: -99, currency: 'IQD' } as const;
  for (const i of [
    item({ id: added.id, status: 'entered', transactionId: added.id, ...amount }),
    item({ id: 'saved', status: 'saved', transactionId: added.id, text: null }),
    item({ id: 'kept', status: 'entered', transactionId: kept, ...amount }),
    item({ id: 'open', status: 'check', reason: 'amount' }),
    item({ id: 'waiting' }),
  ]) await store.addItem(i);
  await store.saveApps([{ pkg: 'fib', label: 'FIB', iqdAccountId: added.accountId, usdAccountId: null }]);
  const others = (await store.items()).filter((i) => ['kept', 'open', 'waiting'].includes(i.id));
  let heard = 0;
  store.onChange(() => heard++);
  await restore(b, b.backup.rows);
  const items = await store.items();
  // The amount stays, so that the same message a minute later is asked about.
  expect(items.find((i) => i.id === added.id)).toMatchObject({ status: 'done', transactionId: null, text: null, ...amount });
  expect(items.find((i) => i.id === 'saved')).toMatchObject({ status: 'done', transactionId: null });
  expect(items.filter((i) => ['kept', 'open', 'waiting'].includes(i.id))).toEqual(others);
  expect((await store.apps())[0].iqdAccountId).toBe(added.accountId);
  expect(heard).toBe(1);
});

test('two budgets are the same only when every value is', async () => {
  const { rows } = await readBackup(await exportJson((await fullBudget()).repo, NOW));
  const copy = (): any => JSON.parse(JSON.stringify(rows));
  expect(sameBudget(rows, copy())).toBe(true);
  const shuffled = copy();
  shuffled.transactions.reverse();
  expect(sameBudget(rows, shuffled)).toBe(true);
  for (const t of ALL_TABLES) {
    for (const c of Object.keys(rows[t][0])) {
      const other = copy();
      other[t][0][c] = c === 'target' || c === 'rule' ? { odd: 1 } : 'odd';
      expect([t, c, sameBudget(rows, other), sameBudget(other, rows)]).toEqual([t, c, false, false]);
    }
    const fewer = copy();
    fewer[t].pop();
    expect([t, sameBudget(rows, fewer), sameBudget(fewer, rows)]).toEqual([t, false, false]);
  }
});

test('20,000 transactions are replaced in a few hundred statements', async () => {
  const b = await emptyBudget();
  const cash = await b.services.createAccount({ name: 'Cash', type: 'cash', currency: 'IQD', startingBalance: 0 });
  const [first] = await b.repo.list<Transaction>('transactions').then(async (r) =>
    r.length ? r : [await b.services.addTransaction({ accountId: cash.id, date: '2026-12-01', amount: -1 })]);
  const { rows } = await readBackup(await exportJson(b.repo, NOW));
  const many = Array.from({ length: 20_000 }, (_, i) => ({ ...first, id: `01900000-0000-7000-9000-${String(i).padStart(12, '0')}`, amount: -i, amountIqd: -i }));
  const next = { ...rows, transactions: many };
  const seen = await readBudget(b.db, BUDGET);
  const client = (b.db as any).$client;
  const prepare = jest.spyOn(client, 'prepare');
  const started = performance.now();
  await replaceBudget(b.db, BUDGET, seen, next);
  if (process.env.MEASURE) console.log(`${Math.round(performance.now() - started)} ms, ${prepare.mock.calls.length} statements`);
  expect(prepare.mock.calls.length).toBeLessThan(500);
  expect(await b.repo.list('transactions')).toHaveLength(20_000);
}, 60_000);
