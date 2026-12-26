import Database from 'better-sqlite3';
import { drizzle } from 'drizzle-orm/better-sqlite3';
import { migrate } from 'drizzle-orm/better-sqlite3/migrator';
import fs from 'fs';
import { createMemoryRepository } from '../../src/data/memoryRepository';
import type { Repository, TableName, UpsertInput } from '../../src/data/repository';
import { chunkEnd } from '../../src/data/importServices';
import { createServices } from '../../src/data/services';
import { editable } from '../../src/data/serviceUtils';
import { createSqliteRepository } from '../../src/data/sqliteRepository';
import { computeBudget } from '../../src/domain/budget';
import { rowId, suggestMapping } from '../../src/domain/importPlan';
import { parseMoneyLover, type MlFile } from '../../src/domain/moneyLover';
import { rateGetter } from '../../src/domain/rates';
import { decodeText } from '../../src/domain/textDecode';
import type { Account, Assignment, Category, CategoryGroup, Payee, RateEntry, Subtransaction, Transaction } from '../../src/domain/types';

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
 * A memory repo that takes an import in several transactions (like the web) unless `atomic`, and whose `failAt`-th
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
    ...(atomic ? { transaction: (fn) => inner.transaction((tx) => fn(flaky(tx))) } : { isTimed: true }),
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

test('a chunk never ends between the two legs of a transfer', () => {
  const rows = [
    { id: 'a', transferPeerId: null },
    { id: 'o', transferPeerId: 'i' },
    { id: 'i', transferPeerId: 'o' },
    { id: 'b', transferPeerId: null },
  ];
  expect(chunkEnd(rows, 0, 2)).toBe(3); // would split o | i → grows to 3
  expect(chunkEnd(rows, 0, 3)).toBe(3);
  expect(chunkEnd(rows, 1, 1)).toBe(3);
  expect(chunkEnd(rows, 2, 1)).toBe(3); // i then b: not a pair
  expect(chunkEnd(rows, 3, 500)).toBe(4);
});

test('a pair at a failing chunk boundary is written whole, and the re-run completes the import', async () => {
  const repo = flakyRepo(2);
  const { svc, mapping, balance } = await setup(repo);
  const m = await mapping();
  // Rows: adj, 2, 3, 4, 5(out), 6(in), 9. A 5-row chunk would end between 5 and 6, so it takes 6 rows.
  await expect(svc.runImport(file, m, { chunkSize: 5 })).rejects.toThrow(STOPPED(6, 7));
  for (const l of [5, 6]) expect(await repo.get<Transaction>('transactions', idOfLine(file, l))).not.toBeNull();
  expect(await svc.runImport(file, m, { chunkSize: 5 })).toMatchObject({ imported: 1, alreadyImported: 5, adjustments: 0 });
  expect(await balance('Cash')).toBe(100_000);
  expect(await balance('FIB')).toBe(1_300_000);
});

test('a re-run writes the missing leg of a transfer that an interrupted import left one-sided', async () => {
  // The first write stores rows up to and including the out leg (line 5), then fails: the in leg is missing.
  const inner = createMemoryRepository('b1');
  let armed = true;
  const repo: Repository = {
    ...inner,
    transaction: (fn) => fn(repo),
    async upsertMany<T>(table: TableName, rows: UpsertInput<T>[]): Promise<T[]> {
      if (table === 'transactions' && armed && rows.length > 1) {
        armed = false;
        const cut = rows.findIndex((r) => (r as { id?: string }).id === idOfLine(file, 5)) + 1;
        await inner.upsertMany<T>(table, rows.slice(0, cut));
        throw new Error('network down');
      }
      return inner.upsertMany<T>(table, rows);
    },
  };
  const { svc, mapping, balance } = await setup(repo);
  const m = await mapping();
  await expect(svc.runImport(file, m)).rejects.toThrow(STOPPED(5, 7));
  expect(await repo.getIncludingDeleted('transactions', idOfLine(file, 6))).toBeNull();
  expect(await svc.runImport(file, m)).toMatchObject({ imported: 2, alreadyImported: 4, adjustments: 0 });
  expect(await repo.get<Transaction>('transactions', idOfLine(file, 6))).toMatchObject({
    kind: 'transfer',
    amount: 200_000,
    transferPeerId: idOfLine(file, 5),
  });
  expect(await balance('Cash')).toBe(100_000);
  expect(await balance('FIB')).toBe(1_300_000);
});

/** The fixture without its Cash "Incoming Transfer" row: the FIB "Outgoing Transfer" is then unpaired. */
const withoutInLeg = () => parseMoneyLover(text.split('\n').filter((l) => !l.includes('Incoming Transfer')).join('\n'));

/** The in leg (line 6 of the full file) was written as a plain row with no peer, and no row points at it. */
async function expectPlainInLeg(repo: Repository) {
  const inLeg = await repo.get<Transaction>('transactions', idOfLine(file, 6));
  expect(inLeg).toMatchObject({ kind: 'normal', amount: 200_000, categoryId: null, transferPeerId: null, transferAccountId: null });
  const live = await repo.list<Transaction>('transactions');
  expect(live.filter((t) => t.transferPeerId === idOfLine(file, 6))).toEqual([]);
  expect(live.filter((t) => t.kind === 'transfer')).toEqual([]);
}

test('an overlapping export that pairs a leg stored as a plain row imports the other leg as a plain row', async () => {
  const { repo, svc, mapping, balance } = await setup();
  const first = withoutInLeg();
  expect(await svc.runImport(first, await mapping(first))).toMatchObject({ imported: 5 });
  expect(await repo.get<Transaction>('transactions', idOfLine(file, 5))).toMatchObject({ kind: 'normal', amount: -200_000 });
  expect(await svc.runImport(file, await mapping())).toMatchObject({ imported: 1, alreadyImported: 5, adjustments: 1 });
  await expectPlainInLeg(repo);
  expect(await balance('Cash')).toBe(100_000);
  expect(await balance('FIB')).toBe(1_300_000);
});

test('an overlapping export that pairs a leg the user deleted imports the other leg as a plain row', async () => {
  const { repo, svc, mapping } = await setup();
  const first = withoutInLeg();
  await svc.runImport(first, await mapping(first));
  await repo.softDelete('transactions', idOfLine(file, 5));
  expect(await svc.runImport(file, await mapping())).toMatchObject({ imported: 1, alreadyImported: 5 });
  await expectPlainInLeg(repo);
  expect((await repo.getIncludingDeleted<Transaction>('transactions', idOfLine(file, 5)))!.deleted).toBe(true);
});

test('an import keeps wallet balances; Ready to Assign moves by the never-budgeted categorised activity', async () => {
  const { repo, svc, mapping, balance } = await setup(createMemoryRepository('b1'));
  await svc.createAccount({ name: 'FIB', type: 'wallet', currency: 'IQD', startingBalance: 50_000 });
  const view = async (month: string) =>
    computeBudget(
      {
        accounts: await repo.list<Account>('accounts'),
        categories: await repo.list<Category>('categories'),
        transactions: await repo.list<Transaction>('transactions'),
        subtransactions: await repo.list<Subtransaction>('subtransactions'),
        assignments: await repo.list<Assignment>('assignments'),
      },
      month,
    );
  expect((await view('2026-12')).readyToAssign).toBe(150_000);
  expect(await svc.runImport(file, await mapping())).toMatchObject({ imported: 6, adjustments: 2 });
  expect(await balance('Cash')).toBe(100_000);
  expect(await balance('FIB')).toBe(50_000);
  const dec = await view('2026-12');
  const food = (await repo.list<Category>('categories')).find((c) => c.name === 'Food & Beverage')!;
  // Food & Beverage spent 50,000 that was never assigned; line 9 (−75,000) waits under Needs a category.
  expect(dec.rows[food.id].activity).toBe(-50_000);
  expect(dec.needsCategory).toBe(-75_000);
  expect(dec.readyToAssign).toBe(150_000 + 50_000);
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
