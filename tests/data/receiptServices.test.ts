import Database from 'better-sqlite3';
import { drizzle } from 'drizzle-orm/better-sqlite3';
import { migrate } from 'drizzle-orm/better-sqlite3/migrator';
import { uuidv7 } from 'uuidv7';
import { createMemoryRepository } from '../../src/data/memoryRepository';
import { createReceiptServices } from '../../src/data/receiptServices';
import { NOT_A_PHOTO } from '../../src/data/receiptStore';
import type { Repository } from '../../src/data/repository';
import { createServices } from '../../src/data/services';
import { createSqliteRepository } from '../../src/data/sqliteRepository';
import { budgetSettingId } from '../../src/domain/budgetSettings';
import { parseReceipts, RECEIPT_LIMIT_REACHED, RECEIPT_PREFIX, removedReceipts } from '../../src/domain/receipts';
import type { BudgetSetting, Transaction } from '../../src/domain/types';

function sqlite(): Repository {
  const db = drizzle(new Database(':memory:'));
  migrate(db, { migrationsFolder: './drizzle' });
  return createSqliteRepository(db, 'b1');
}

describe.each<[string, () => Repository]>([
  ['sqlite', sqlite],
  ['memory', () => createMemoryRepository('b1')],
])('receipts on the %s repository', (_name, make) => {
  async function setup() {
    const repo = make();
    const s = createServices(repo, () => 1_310_000);
    const r = createReceiptServices(repo);
    await s.seedBudget('Home', ['Groceries', 'Fuel']);
    const cash = await s.createAccount({ name: 'Cash', type: 'cash', currency: 'IQD', startingBalance: 0 });
    const card = await s.createAccount({ name: 'Card', type: 'card', currency: 'IQD', startingBalance: 100 });
    const pay = await s.addTransaction({ accountId: cash.id, date: '2026-12-01', amount: -5 });
    const ids: string[] = [];
    const add = async (transactionId = pay.id, id = uuidv7()) => {
      ids.push(id);
      return r.addReceipt({ id, transactionId, size: 1000, width: 30, height: 40 });
    };
    const all = async () => parseReceipts(await repo.list<BudgetSetting>('budget_settings'));
    /** The rows of all photos that were added, deleted ones too. */
    const stored = async () =>
      Promise.all(ids.map(async (id) => (await repo.getIncludingDeleted<BudgetSetting>('budget_settings', budgetSettingId('b1', RECEIPT_PREFIX + id)))!));
    const removed = async () => removedReceipts(await stored()).map((x) => x.id);
    return { repo, s, r, cash, card, pay, add, all, stored, removed };
  }

  test('a photo is one setting of the budget', async () => {
    const { add, all, pay, stored } = await setup();
    const saved = await add();
    expect(saved).toMatchObject({ transactionId: pay.id, size: 1000, width: 30, height: 40 });
    expect(await all()).toEqual([saved]);
    expect((await stored())[0].key).toBe(`receipt:${saved.id}`);
  });

  test('at most three per payment, and a try that is repeated is not a fourth', async () => {
    const { add, all, s, cash } = await setup();
    await add();
    await add();
    const third = await add();
    await expect(add()).rejects.toThrow(RECEIPT_LIMIT_REACHED);
    const again = await add(third.transactionId, third.id);
    expect(again.addedAt).toBe(third.addedAt);
    expect(await all()).toHaveLength(3);
    const other = await s.addTransaction({ accountId: cash.id, date: '2026-12-01', amount: -5 });
    await add(other.id);
  });

  test('only on an expense or income that is there', async () => {
    const { add, all, s, cash, card, pay } = await setup();
    const [from] = await s.addTransfer({ fromAccountId: cash.id, toAccountId: card.id, amount: 1, date: '2026-12-01' });
    await expect(add(from.id)).rejects.toThrow('transfer');
    await s.deleteTransaction(pay.id);
    await expect(add()).rejects.toThrow('Transaction not found');
    expect(await all()).toEqual([]);
  });

  test('sizes are stored as whole numbers; ones that are none are refused before anything is written', async () => {
    const { repo, r, all, pay } = await setup();
    const photo = { id: uuidv7(), transactionId: pay.id, size: 1000, width: 1066.67, height: 0.2 };
    expect(await r.addReceipt(photo)).toMatchObject({ size: 1000, width: 1067, height: 1 });
    expect(await all()).toHaveLength(1);
    // As on the web, where a write can't be taken back.
    const web = { ...repo, transaction: (fn: (x: Repository) => unknown) => fn(web) } as Repository;
    const upsert = jest.fn(repo.upsert);
    web.upsert = upsert as never;
    for (const bad of [{ width: NaN }, { height: 0 }, { width: -5 }, { width: Infinity }, { height: 1e300 }, { size: 0 }, { id: 'x' }])
      await expect(createReceiptServices(web).addReceipt({ ...photo, id: uuidv7(), ...bad })).rejects.toThrow(NOT_A_PHOTO);
    expect(upsert).not.toHaveBeenCalled();
  });

  test('deleting a payment never fails for its photos, nor does replacing it; what then stays is not taken for removed', async () => {
    const { repo, add, all, removed, s, cash, card, pay } = await setup();
    const photo = await add();
    const other = await s.addTransaction({ accountId: cash.id, date: '2026-12-01', amount: -5 });
    const second = await add(other.id);
    let isBroken = { list: true, upsert: false };
    const web = {
      ...repo,
      isPiecemeal: true,
      transaction: (fn: (x: Repository) => unknown) => fn(web),
      list: async (t: never, w: never) => (t === 'budget_settings' && isBroken.list ? Promise.reject(new Error('net')) : repo.list(t, w)),
      upsert: async (t: never, row: never) => (t === 'budget_settings' && isBroken.upsert ? Promise.reject(new Error('net')) : repo.upsert(t, row)),
    } as unknown as Repository;
    const onWeb = createServices(web, () => 1);
    await onWeb.deleteTransaction(pay.id);
    expect(await repo.get('transactions', pay.id)).toBeNull();
    isBroken = { list: false, upsert: true };
    await onWeb.replaceWithTransfer(other.id, { fromAccountId: cash.id, toAccountId: card.id, amount: 5, date: '2026-12-01' });
    expect(await repo.get('transactions', other.id)).toBeNull();
    expect(await all()).toEqual([photo, second]);
    expect(await removed()).toEqual([]);
  });

  test('in a real transaction an error of the database is not swallowed: all of it is undone, and the photos move last', async () => {
    const { repo, add, all, s, cash, card, pay } = await setup();
    const photo = await add();
    const written: string[] = [];
    let isBroken = true;
    const watched = {
      ...repo,
      transaction: (fn: (x: Repository) => unknown) =>
        repo.transaction(async (tx) => {
          const inside = {
            ...tx,
            transaction: (f: (x: Repository) => unknown) => f(inside),
            upsert: async (t: never, row: never) => {
              written.push(t);
              if (t === 'budget_settings' && isBroken) throw new Error('disk I/O error');
              return tx.upsert(t, row);
            },
            upsertMany: async (t: never, rows: never) => {
              written.push(t);
              if (t === 'budget_settings' && isBroken) throw new Error('disk I/O error');
              return tx.upsertMany(t, rows);
            },
          } as unknown as Repository;
          return fn(inside);
        }),
    } as unknown as Repository;
    const onPhone = createServices(watched, () => 1);
    const replace = () => onPhone.replaceWithTransfer(pay.id, { fromAccountId: cash.id, toAccountId: card.id, amount: 5, date: '2026-12-01' });
    await expect(replace()).rejects.toThrow('disk I/O error');
    await expect(onPhone.deleteTransaction(pay.id)).rejects.toThrow('disk I/O error');
    expect(await repo.get('transactions', pay.id)).not.toBeNull();
    expect((await repo.list<Transaction>('transactions')).filter((t) => t.kind === 'transfer')).toEqual([]);
    expect(await all()).toEqual([photo]);
    isBroken = false;
    written.length = 0;
    const [leg] = await replace();
    expect(written.at(-1)).toBe('budget_settings');
    expect(written.filter((t) => t === 'budget_settings')).toHaveLength(1);
    expect(await all()).toEqual([{ ...photo, transactionId: leg.id }]);
  });

  test('removing deletes the row and says in it that the owner did; undoing gives the same photo back', async () => {
    const { add, all, r, removed } = await setup();
    const photo = await add();
    const other = await add();
    await r.removeReceipt(photo.id);
    expect(await all()).toEqual([other]);
    expect(await removed()).toEqual([photo.id]);
    await r.removeReceipt(photo.id); // already gone
    await r.undoRemoveReceipt(photo.id);
    expect(await all()).toEqual([photo, other]);
    expect(await removed()).toEqual([]);
    await r.undoRemoveReceipt(photo.id); // already back
    expect(await all()).toHaveLength(2);
  });

  test('undoing never makes a fourth, and never a photo of a payment that is gone', async () => {
    const { add, all, r, s, pay } = await setup();
    const photo = await add();
    await r.removeReceipt(photo.id);
    for (let i = 0; i < 3; i++) await add();
    await expect(r.undoRemoveReceipt(photo.id)).rejects.toThrow(RECEIPT_LIMIT_REACHED);
    await s.deleteTransaction(pay.id);
    await expect(r.undoRemoveReceipt(photo.id)).rejects.toThrow('Transaction not found');
    expect(await all()).toEqual([]);
  });

  test('deleting a payment removes its photos, and no others', async () => {
    const { add, all, removed, s, cash, pay } = await setup();
    const other = await s.addTransaction({ accountId: cash.id, date: '2026-12-01', amount: -5 });
    const photo = await add();
    const kept = await add(other.id);
    await s.deleteTransaction(pay.id);
    expect(await all()).toEqual([kept]);
    expect(await removed()).toEqual([photo.id]);
  });

  test('a payment that cannot be deleted keeps its photos', async () => {
    const { add, all, s, pay } = await setup();
    const photo = await add();
    await s.updateTransaction(pay.id, { cleared: 'reconciled' });
    await expect(s.deleteTransaction(pay.id)).rejects.toThrow('reconciled');
    expect(await all()).toEqual([photo]);
  });

  test('an account that is deleted takes the photo of its starting balance with it', async () => {
    const { add, removed, repo, s, card } = await setup();
    const [start] = await repo.list<Transaction>('transactions', { accountId: card.id });
    const photo = await add(start.id);
    await s.deleteAccount(card.id);
    expect(await removed()).toEqual([photo.id]);
  });

  test('a payment that becomes a transfer or a split was not deleted: its photos stay with it', async () => {
    const { add, all, removed, repo, s, cash, card, pay } = await setup();
    const photo = await add();
    const rows = await s.replaceWithTransfer(pay.id, { fromAccountId: cash.id, toAccountId: card.id, amount: 5, date: '2026-12-01' });
    const leg = rows.find((t) => t.accountId === cash.id)!;
    expect(await all()).toEqual([{ ...photo, transactionId: leg.id }]);
    expect(await removed()).toEqual([]);
    await s.deleteTransaction(rows.find((t) => t.accountId === card.id)!.id); // from the other side
    expect(await removed()).toEqual([photo.id]);

    const c = (await repo.list<{ id: string; name: string }>('categories')).find((x) => x.name === 'Fuel')!.id;
    const split = await s.addTransaction({ accountId: cash.id, date: '2026-12-01', amount: -5 });
    const on = await add(split.id);
    await s.replaceSplits(split.id, { amount: -5, splits: [{ categoryId: c, amount: -2 }, { categoryId: c, amount: -3 }] });
    expect(await all()).toEqual([on]);
  });
});
