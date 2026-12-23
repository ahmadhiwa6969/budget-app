import Database from 'better-sqlite3';
import { drizzle } from 'drizzle-orm/better-sqlite3';
import { migrate } from 'drizzle-orm/better-sqlite3/migrator';
import { captureStore } from '../../src/data/captureStore';
import { createSqliteRepository } from '../../src/data/sqliteRepository';
import { createServices } from '../../src/data/services';
import type { Account, Category, CategoryGroup, Payee, Subtransaction, Transaction } from '../../src/domain/types';
import { Platform } from 'react-native';
import { parseFavourites } from '../../src/domain/favourites';
import { csvField } from '../../src/domain/csv';
import { CSV_HEADER, searchCsvFileName, transactionsCsv, csvFileName, EXPORT_TABLES, exportJson, exportTransactionsCsv, jsonFileName, plainAmount, shareFile } from '../../src/platform/export';

const RATES = { IQD: 1000, USD: 1_310_000 } as Record<string, number>;
async function setup() {
  const db = drizzle(new Database(':memory:'));
  migrate(db, { migrationsFolder: './drizzle' });
  const repo = createSqliteRepository(db, 'b1');
  const svc = createServices(repo, (c) => RATES[c]);
  await svc.seedBudget('Home', ['Groceries', 'Fuel']);
  const cat = async (n: string) => (await repo.list<Category>('categories')).find((c) => c.name === n)!.id;
  return { db, repo, svc, cat };
}

describe('csv helpers', () => {
  test('csv escapes commas and quotes', () => {
    expect(csvField('plain')).toBe('plain');
    expect(csvField('a,b')).toBe('"a,b"');
    expect(csvField('say "hi"')).toBe('"say ""hi"""');
    expect(csvField('two\nlines')).toBe('"two\nlines"');
    expect(csvField('cr\rhere')).toBe('"cr\rhere"');
  });
  test('plainAmount uses a dot decimal and ASCII minus', () => {
    expect(plainAmount(-1250, 2)).toBe('-12.50');
    expect(plainAmount(5, 2)).toBe('0.05');
    expect(plainAmount(-350000, 0)).toBe('-350000');
  });
  test('file names carry the date', () => {
    const d = new Date(2026, 11, 9);
    expect(jsonFileName(d)).toBe('budget-2026-12-09.json');
    expect(csvFileName(d)).toBe('transactions-2026-12-09.csv');
  });
});

describe('exportJson', () => {
  test('json round-trips row counts', async () => {
    const { repo, svc, cat } = await setup();
    const a = await svc.createAccount({ name: 'Cash', type: 'cash', currency: 'IQD', startingBalance: 100_000 });
    await svc.addTransaction({ accountId: a.id, date: '2026-12-01', amount: -5000, categoryId: await cat('Groceries'), payeeName: 'Shop' });
    const gone = await svc.addTransaction({ accountId: a.id, date: '2026-12-02', amount: -100, categoryId: await cat('Fuel') });
    await svc.deleteTransaction(gone.id);
    const s = await svc.createSchedule(
      { accountId: a.id, categoryId: await cat('Fuel'), amount: -2000, rule: { freq: 'month', every: 1 }, startDate: '2027-01-05', remind: false },
      '2026-12-09',
    );
    const now = new Date('2026-12-09T10:00:00.000Z');
    const parsed = JSON.parse(await exportJson(repo, now));
    expect(parsed.version).toBe(1);
    expect(parsed.exportedAt).toBe(now.toISOString());
    expect(parsed.budget.name).toBe('Home');
    for (const t of EXPORT_TABLES) expect(parsed[t]).toHaveLength((await repo.list(t)).length);
    expect(parsed.transactions.some((t: Transaction) => t.id === gone.id)).toBe(false);
    expect(parsed.transactions.length).toBeGreaterThan(0);
    expect(EXPORT_TABLES).toContain('scheduled_transactions');
    expect(EXPORT_TABLES).toContain('budget_settings');
    expect(parsed.scheduled_transactions).toEqual([expect.objectContaining({ id: s.id, rule: { freq: 'month', every: 1 } })]);
  });

  test('favourites are exported as their settings rows', async () => {
    const { repo, svc } = await setup();
    const a = await svc.createAccount({ name: 'Cash', type: 'cash', currency: 'IQD', startingBalance: 0 });
    const f = await svc.saveFavourite({ name: 'Taxi', mode: 'expense', amount: 3000, accountId: a.id, payeeId: null, categoryId: null, memo: null });
    const parsed = JSON.parse(await exportJson(repo));
    expect(parseFavourites(parsed.budget_settings)).toEqual([f]);
  });
});

describe('captured messages', () => {
  // The message is invented.
  test('an entered payment is exported, the message it came from is not', async () => {
    const { db, repo, svc, cat } = await setup();
    const a = await svc.createAccount({ name: 'Cash', type: 'cash', currency: 'IQD', startingBalance: 0 });
    const tx = await svc.addTransaction({ accountId: a.id, date: '2026-12-01', amount: -7250, categoryId: await cat('Fuel') });
    const added = await captureStore(db).addItem({
      id: tx.id, pkg: 'test.pay', postedAt: 1, text: 'Zagros Test Shop took 7,250 IQD ••', status: 'entered', reason: null, detail: null,
      signedAmount: -7250, currency: 'IQD', transactionId: tx.id, keepBoth: false,
    });
    expect(added).toBe(true);
    const json = await exportJson(repo);
    const csv = await exportTransactionsCsv(repo);
    expect(JSON.parse(json).transactions).toContainEqual(expect.objectContaining({ id: tx.id, amount: -7250, name: null }));
    for (const out of [json, csv]) {
      expect(out).toContain('-7250');
      expect(out).not.toMatch(/Zagros|test\.pay|capture_/);
    }
  });
});

describe('exportTransactionsCsv', () => {
  async function fixture() {
    const { repo, svc, cat } = await setup();
    const cash = await svc.createAccount({ name: 'Cash', type: 'cash', currency: 'IQD', startingBalance: 0 });
    const usd = await svc.createAccount({ name: 'Dollars', type: 'cash', currency: 'USD', startingBalance: 0 });
    const fib = await svc.createAccount({ name: 'FIB', type: 'card', currency: 'IQD', startingBalance: 0 });
    return { repo, svc, cat, cash, usd, fib };
  }
  const linesOf = (csv: string) => csv.replace('\uFEFF', '').split('\r\n');

  test('csv starts with a BOM and the exact header, CRLF throughout', async () => {
    const { repo } = await setup();
    const csv = await exportTransactionsCsv(repo);
    expect(csv.startsWith('\uFEFFDate,Account,Payee,Category group,Category,Memo,Amount,Currency,Amount IQD,Transfer account,Approved\r\n')).toBe(true);
    expect(csv.endsWith('\r\n')).toBe(true);
    expect(csv.replace(/\r\n/g, '')).not.toMatch(/\n/);
  });

  test('expense, USD, income and quoting lines', async () => {
    const { repo, svc, cat, cash, usd } = await fixture();
    await svc.addTransaction({ accountId: cash.id, date: '2026-12-01', amount: -5000, categoryId: await cat('Groceries'), payeeName: 'Shop' });
    await svc.addTransaction({ accountId: usd.id, date: '2026-12-02', amount: -1250, categoryId: await cat('Fuel'), name: 'غداء, مع علي', approved: false });
    await svc.addTransaction({ accountId: cash.id, date: '2026-12-03', amount: 1_000_000, name: 'Salary', categoryId: (await repo.list<Category>('categories')).find((c) => c.systemKey === 'rta')!.id });
    const lines = linesOf(await exportTransactionsCsv(repo));
    expect(lines).toContain('2026-12-01,Cash,Shop,Everyday,Groceries,,-5000,IQD,-5000,,yes');
    expect(lines).toContain('2026-12-02,Dollars,,Everyday,Fuel,"غداء, مع علي",-12.50,USD,-16375,,no');
    expect(lines).toContain('2026-12-03,Cash,,,Ready to Assign,Salary,1000000,IQD,1000000,,yes');
    expect(lines.at(-1)).toBe('');
  });

  test('export-all writes both transfer legs', async () => {
    const { repo, svc, cash, fib } = await fixture();
    await svc.addTransfer({ fromAccountId: cash.id, toAccountId: fib.id, amount: 50_000, date: '2026-12-04' });
    const lines = linesOf(await exportTransactionsCsv(repo));
    expect(lines).toContain('2026-12-04,Cash,,,,,-50000,IQD,-50000,FIB,yes');
    expect(lines).toContain('2026-12-04,FIB,,,,,50000,IQD,50000,Cash,yes');
  });

  test('splits expand to parts; part memo else parent memo; deleted and revaluation rows are skipped', async () => {
    const { repo, svc, cat, cash } = await fixture();
    await svc.addTransaction({
      accountId: cash.id, date: '2026-12-05', amount: -30_000, name: 'market',
      splits: [{ categoryId: await cat('Groceries'), amount: -20_000, name: 'veg' }, { categoryId: await cat('Fuel'), amount: -10_000 }],
    });
    const gone = await svc.addTransaction({ accountId: cash.id, date: '2026-12-06', amount: -1, categoryId: await cat('Fuel') });
    await svc.deleteTransaction(gone.id);
    await repo.upsert<Transaction>('transactions', {
      ...((await repo.list<Transaction>('transactions'))[0] as any), id: undefined, kind: 'revaluation', date: '2026-12-07', name: 'reval',
    });
    const csv = await exportTransactionsCsv(repo);
    const lines = linesOf(csv);
    expect(lines).toContain('2026-12-05,Cash,,Everyday,Groceries,veg,-20000,IQD,-20000,,yes');
    expect(lines).toContain('2026-12-05,Cash,,Everyday,Fuel,market,-10000,IQD,-10000,,yes');
    expect(csv).not.toContain('2026-12-06');
    expect(csv).not.toContain('2026-12-07');
    expect(csv).not.toContain('−');
  });

  test('transactionsCsv with parts writes only those parts', async () => {
    const { repo, svc, cat, cash } = await fixture();
    await svc.addTransaction({
      accountId: cash.id, date: '2026-12-05', amount: -30_000, name: 'market',
      splits: [{ categoryId: await cat('Groceries'), amount: -20_000, name: 'veg' }, { categoryId: await cat('Fuel'), amount: -10_000 }],
    });
    const [accounts, categories, groups, payees, txs, subtransactions] = await Promise.all([
      repo.list<Account>('accounts'), repo.list<Category>('categories'), repo.list<CategoryGroup>('category_groups'),
      repo.list<Payee>('payees'), repo.list<Transaction>('transactions'), repo.list<Subtransaction>('subtransactions'),
    ]);
    const split = txs.find((t) => t.kind === 'split')!;
    const fuelPart = subtransactions.find((s) => s.categoryId === categories.find((c) => c.name === 'Fuel')!.id)!;
    const lines = linesOf(transactionsCsv([{ tx: split, parts: [fuelPart] }], { accounts, categories, groups, payees, subtransactions }));
    expect(lines).toEqual([CSV_HEADER, '2026-12-05,Cash,,Everyday,Fuel,market,-10000,IQD,-10000,,yes', '']);
  });

  test('file names', () => {
    expect(searchCsvFileName(new Date(2026, 11, 20))).toBe('search-2026-12-20.csv');
  });
});

describe('web download (M8)', () => {
  test('the object URL is revoked only after the click has had time to start the download', async () => {
    jest.useFakeTimers();
    const restoreOS = jest.replaceProperty(Platform, 'OS', 'web');
    const order: string[] = [];
    const anchor = { click: () => order.push('click'), remove: jest.fn(), href: '', download: '' };
    (global as any).document = { createElement: () => anchor, body: { appendChild: jest.fn() } };
    const urls = { createObjectURL: jest.fn(() => 'blob:x'), revokeObjectURL: jest.fn(() => order.push('revoke')) };
    const realURL = global.URL;
    (global as any).URL = Object.assign(function () {}, urls);
    try {
      await shareFile('budget.json', '{}', 'application/json');
      expect(order).toEqual(['click']);
      expect(urls.revokeObjectURL).not.toHaveBeenCalled();
      jest.runAllTimers();
      expect(urls.revokeObjectURL).toHaveBeenCalledWith('blob:x');
    } finally {
      (global as any).URL = realURL;
      delete (global as any).document;
      restoreOS.restore();
      jest.useRealTimers();
    }
  });
});
