import Database from 'better-sqlite3';
import { drizzle } from 'drizzle-orm/better-sqlite3';
import { migrate } from 'drizzle-orm/better-sqlite3/migrator';
import { createSqliteRepository } from '../../src/data/sqliteRepository';
import { createServices } from '../../src/data/services';
import type { Account, Category, Transaction } from '../../src/domain/types';
import { Platform } from 'react-native';
import { csvField, CSV_HEADER, csvFileName, EXPORT_TABLES, exportJson, exportTransactionsCsv, jsonFileName, plainAmount, shareFile } from '../../src/platform/export';

const RATES = { IQD: 1000, USD: 1_310_000 } as Record<string, number>;
async function setup() {
  const db = drizzle(new Database(':memory:'));
  migrate(db, { migrationsFolder: './drizzle' });
  const repo = createSqliteRepository(db, 'b1');
  const svc = createServices(repo, (c) => RATES[c]);
  await svc.seedBudget('Home', ['Groceries', 'Fuel']);
  const cat = async (n: string) => (await repo.list<Category>('categories')).find((c) => c.name === n)!.id;
  return { repo, svc, cat };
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
    expect(parsed.scheduled_transactions).toEqual([expect.objectContaining({ id: s.id, rule: { freq: 'month', every: 1 } })]);
  });
});

describe('exportTransactionsCsv', () => {
  test('header, quoting, negative IQD and 2-decimal USD with rate', async () => {
    const { repo, svc, cat } = await setup();
    const cash = await svc.createAccount({ name: 'Cash', type: 'cash', currency: 'IQD', startingBalance: 0 });
    const usd = await svc.createAccount({ name: 'Dollars', type: 'cash', currency: 'USD', startingBalance: 0 });
    await svc.addTransaction({ accountId: cash.id, date: '2026-12-03', amount: -5000, categoryId: await cat('Groceries'), payeeName: 'Al, "Best" Shop', name: 'milk' });
    await svc.addTransaction({ accountId: usd.id, date: '2026-12-02', amount: -1250, categoryId: await cat('Fuel') });
    const lines = (await exportTransactionsCsv(repo)).split('\n');
    expect(lines[0]).toBe(CSV_HEADER);
    expect(lines.at(-1)).toBe('');
    expect(lines).toContain('2026-12-02,Dollars,,,Fuel,-12.50,USD,-16375,1310,uncleared');
    expect(lines).toContain('2026-12-03,Cash,"Al, ""Best"" Shop",milk,Groceries,-5000,IQD,-5000,1,uncleared');
    expect(lines.indexOf('2026-12-02,Dollars,,,Fuel,-12.50,USD,-16375,1310,uncleared')).toBeLessThan(
      lines.findIndex((l) => l.startsWith('2026-12-03')),
    );
  });

  test('splits expand per sub; transfers get a label; deleted and revaluation rows are skipped', async () => {
    const { repo, svc, cat } = await setup();
    const cash = await svc.createAccount({ name: 'Cash', type: 'cash', currency: 'IQD', startingBalance: 0 });
    const usd = await svc.createAccount({ name: 'Dollars', type: 'cash', currency: 'USD', startingBalance: 0 });
    await svc.addTransaction({
      accountId: cash.id, date: '2026-12-04', amount: -9000, name: 'big shop',
      splits: [{ categoryId: await cat('Groceries'), amount: -6000, name: 'food' }, { categoryId: await cat('Fuel'), amount: -3000 }],
    });
    await svc.addTransfer({ fromAccountId: cash.id, toAccountId: usd.id, amount: 131000, receivedAmount: 10000, date: '2026-12-05' });
    const gone = await svc.addTransaction({ accountId: cash.id, date: '2026-12-06', amount: -1, categoryId: await cat('Fuel') });
    await svc.deleteTransaction(gone.id);
    await repo.upsert<Transaction>('transactions', {
      ...((await repo.list<Transaction>('transactions'))[0] as any), id: undefined, kind: 'revaluation', date: '2026-12-07', name: 'reval',
    });
    const csv = await exportTransactionsCsv(repo);
    expect(csv).toContain('2026-12-04,Cash,,food,Groceries,-6000,IQD,-6000,1,uncleared');
    expect(csv).toContain('2026-12-04,Cash,,big shop,Fuel,-3000,IQD,-3000,1,uncleared');
    expect(csv).toContain('2026-12-05,Cash,,,Transfer: Dollars,-131000,IQD,-131000,1,uncleared');
    expect(csv).toContain('2026-12-05,Dollars,,,Transfer: Cash,100.00,USD,131000,1310,uncleared');
    expect(csv).not.toContain('2026-12-06');
    expect(csv).not.toContain('2026-12-07');
    expect(csv).not.toContain('−');
    expect((await repo.list<Account>('accounts')).length).toBe(2);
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
