import Database from 'better-sqlite3';
import { drizzle } from 'drizzle-orm/better-sqlite3';
import { migrate } from 'drizzle-orm/better-sqlite3/migrator';
import { uuidv7 } from 'uuidv7';
import { createMemoryRepository } from '../../src/data/memoryRepository';
import { createReceiptServices } from '../../src/data/receiptServices';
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
