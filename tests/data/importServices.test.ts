import Database from 'better-sqlite3';
import { drizzle } from 'drizzle-orm/better-sqlite3';
import { migrate } from 'drizzle-orm/better-sqlite3/migrator';
import fs from 'fs';
import { createMemoryRepository } from '../../src/data/memoryRepository';
import type { Repository, TableName, UpsertInput } from '../../src/data/repository';
import { createServices } from '../../src/data/services';
import { editable } from '../../src/data/serviceUtils';
import { createSqliteRepository } from '../../src/data/sqliteRepository';
import { rowId, suggestMapping } from '../../src/domain/importPlan';
import { parseMoneyLover, type MlFile } from '../../src/domain/moneyLover';
import { rateGetter } from '../../src/domain/rates';
import { decodeText } from '../../src/domain/textDecode';
import type { Account, Category, CategoryGroup, Payee, RateEntry, Transaction } from '../../src/domain/types';

const text = decodeText(new Uint8Array(fs.readFileSync('tests/fixtures/moneylover/semicolon-dmy.csv')));
const file = parseMoneyLover(text);
const STOPPED = (done: number, total: number) =>
  `Import stopped after ${done} of ${total} rows. Run the import again with the same file to finish — nothing will be duplicated.`;

function sqliteRepo(): Repository {
  const db = drizzle(new Database(':memory:'));
  migrate(db, { migrationsFolder: './drizzle' });
  return createSqliteRepository(db, 'b1');
}

async function setup(repo: Repository = sqliteRepo()) {
  const ratesRef: { current: RateEntry[] } = { current: [] };
  const svc = createServices(repo, rateGetter(ratesRef));
  await svc.seedBudget('Home', ['Groceries']);
  await svc.createAccount({ name: 'Cash', type: 'cash', currency: 'IQD', startingBalance: 100_000 });
  const mapping = async (f: MlFile = file) =>
    suggestMapping(f, await repo.list<Account>('accounts'), await repo.list<Category>('categories'));
  const balance = async (name: string) => {
    const account = (await repo.list<Account>('accounts')).find((a) => a.name === name)!;
    return (await repo.list<Transaction>('transactions', { accountId: account.id })).reduce((s, t) => s + t.amount, 0);
  };
  const counts = async () => {
    const out: Record<string, number> = {};
    for (const t of ['transactions', 'category_groups', 'categories', 'accounts', 'payees'] as TableName[])
      out[t] = (await repo.list(t)).length;
    return out;
  };
  return { repo, svc, ratesRef, mapping, balance, counts };
}

const idOfLine = (f: MlFile, l: number) => rowId('b1', f.rows.find((r) => r.line === l)!.key);

/**
 * A memory repo whose transaction() is not atomic (like the web), and whose `failAt`-th
 * upsertMany on 'transactions' throws once.
 */
function flakyRepo(failAt: number, atomic = false): Repository {
  const inner = createMemoryRepository('b1');
  let calls = 0;
  const flaky = (r: Repository): Repository => ({
    ...r,
    async upsertMany<T>(table: TableName, rows: UpsertInput<T>[]): Promise<T[]> {
      if (table === 'transactions' && ++calls === failAt) throw new Error('network down');
      return r.upsertMany<T>(table, rows);
    },
  });
  const outer = flaky(inner);
  return {
    ...outer,
    transaction: atomic ? (fn) => inner.transaction((tx) => fn(flaky(tx))) : (fn) => fn(outer),
  };
}

test('imports the semicolon file: balances kept, Imported group, transfers, approved', async () => {
  const { repo, svc, mapping, balance } = await setup();
  const r = await svc.runImport(file, await mapping());
  expect(r).toEqual({ imported: 6, alreadyImported: 0, bad: 2, adjustments: 1 });
  expect(await balance('Cash')).toBe(100_000);
  expect(await balance('FIB')).toBe(1_300_000);
  const group = (await repo.list<CategoryGroup>('category_groups')).find((g) => g.name === 'Imported')!;
  expect(group).toBeDefined();
  const food = (await repo.list<Category>('categories', { groupId: group.id })).map((c) => c.name);
  expect(food).toEqual(['Food & Beverage']);
  const rta = (await repo.list<Category>('categories', { systemKey: 'rta' }))[0];
  expect((await repo.get<Transaction>('transactions', idOfLine(file, 4)))!.categoryId).toBe(rta.id);
  const out = (await repo.get<Transaction>('transactions', idOfLine(file, 5)))!;
  expect(out).toMatchObject({ kind: 'transfer', transferPeerId: idOfLine(file, 6) });
  const ali = (await repo.list<Payee>('payees')).find((p) => p.name === 'Ali')!;
  expect((await repo.get<Transaction>('transactions', idOfLine(file, 9)))!).toMatchObject({ payeeId: ali.id, categoryId: null });
  const imported = (await repo.list<Transaction>('transactions')).filter((t) => t.name !== 'Starting balance');
  expect(imported).toHaveLength(7);
  expect(imported.every((t) => t.approved && t.cleared === 'cleared')).toBe(true);
});

test('re-running the same file writes nothing', async () => {
  const { svc, mapping, counts } = await setup();
  const stale = await mapping();
  await svc.runImport(file, stale);
  const before = await counts();
  const again = { imported: 0, alreadyImported: 6, bad: 2, adjustments: 0 };
  expect(await svc.runImport(file, stale)).toEqual(again);
  expect(await svc.runImport(file, await mapping())).toEqual(again);
  expect(await counts()).toEqual(before);
});

test('an edited or deleted imported row stays edited or deleted after re-import', async () => {
  const { repo, svc, mapping } = await setup();
  await svc.runImport(file, await mapping());
  const two = (await repo.get<Transaction>('transactions', idOfLine(file, 2)))!;
  await repo.upsert<Transaction>('transactions', { ...editable(two), amount: -30_000, amountIqd: -30_000 });
  await repo.softDelete('transactions', idOfLine(file, 3));
  await svc.runImport(file, await mapping());
  expect((await repo.get<Transaction>('transactions', idOfLine(file, 2)))!.amount).toBe(-30_000);
  expect((await repo.getIncludingDeleted<Transaction>('transactions', idOfLine(file, 3)))!.deleted).toBe(true);
});

test('a later overlapping export adds only the new row and its own adjustment', async () => {
  const { repo, svc, mapping, balance } = await setup();
  await svc.runImport(file, await mapping());
  const later = parseMoneyLover(text + '9;"18/12/2026";"Food & Beverage";"-10.000";"IQD";"";"Cash";""\n');
  expect(await svc.runImport(later, await mapping(later))).toEqual({ imported: 1, alreadyImported: 6, bad: 2, adjustments: 1 });
  const adjustments = (await repo.list<Transaction>('transactions')).filter((t) => t.name === 'Balance adjustment before import');
  expect(adjustments.map((t) => [t.amount, t.date]).sort()).toEqual([
    [-75_000, '2026-12-04'],
    [10_000, '2026-12-17'],
  ]);
  expect(await balance('Cash')).toBe(100_000);
});

test('a failed non-atomic import finishes on re-run with one adjustment', async () => {
  const repo = flakyRepo(2);
  const { svc, mapping, balance } = await setup(repo);
  const m = await mapping();
  await expect(svc.runImport(file, m, { chunkSize: 2 })).rejects.toThrow(STOPPED(2, 7));
  const r = await svc.runImport(file, m, { chunkSize: 2 });
  expect(r).toMatchObject({ imported: 5, alreadyImported: 1, adjustments: 0 });
  expect(await balance('Cash')).toBe(100_000);
  expect(await balance('FIB')).toBe(1_300_000);
  expect((await repo.list<Transaction>('transactions')).filter((t) => t.name === 'Balance adjustment before import')).toHaveLength(1);
  expect((await repo.list<Account>('accounts')).filter((a) => a.name === 'FIB')).toHaveLength(1);
});

test('a failed atomic memory import reports 0 written and leaves no imported rows', async () => {
  const { svc, mapping, counts } = await setup(flakyRepo(2, true));
  const m = await mapping();
  const before = (await counts()).transactions;
  await expect(svc.runImport(file, m, { chunkSize: 2 })).rejects.toThrow(STOPPED(0, 7));
  expect((await counts()).transactions).toBe(before);
  expect(await svc.runImport(file, m, { chunkSize: 2 })).toMatchObject({ imported: 6, adjustments: 1 });
});

test('a failed SQLite import rolls back and reports 0 written', async () => {
  const inner = sqliteRepo();
  let calls = 0;
  const repo: Repository = {
    ...inner,
    transaction: (fn) =>
      inner.transaction((tx) =>
        fn({
          ...tx,
          upsertMany: async (table, rows) => {
            if (table === 'transactions' && ++calls === 2) throw new Error('disk full');
            return tx.upsertMany(table, rows as any) as any;
          },
        }),
      ),
  };
  const { svc, mapping, balance } = await setup(repo);
  await expect(svc.runImport(file, await mapping(), { chunkSize: 2 })).rejects.toThrow(STOPPED(0, 7));
  expect(await balance('Cash')).toBe(100_000);
  expect((await inner.list<Transaction>('transactions')).filter((t) => t.name !== 'Starting balance')).toHaveLength(0);
});

test('keepBalances off changes balances by the imported net', async () => {
  const { svc, mapping, balance } = await setup();
  const r = await svc.runImport(file, { ...(await mapping()), keepBalances: false });
  expect(r.adjustments).toBe(0);
  expect(await balance('Cash')).toBe(175_000);
});

test('progress reports written of total per chunk', async () => {
  const { svc, mapping } = await setup();
  const seen: [number, number][] = [];
  await svc.runImport(file, await mapping(), { chunkSize: 3, onProgress: (w, t) => seen.push([w, t]) });
  expect(seen).toEqual([
    [3, 7],
    [6, 7],
    [7, 7],
  ]);
});

test('a USD wallet without a rate is refused', async () => {
  const { svc, mapping, counts } = await setup();
  const usdFile = parseMoneyLover('Date;Amount;Currency;Wallet;Category\n05/12/2026;-12.50;USD;Dollars;Food\n');
  const before = await counts();
  await expect(svc.runImport(usdFile, await mapping(usdFile))).rejects.toThrow('No exchange rate for USD. Set one in Settings → Rates.');
  expect(await counts()).toEqual(before);
});
