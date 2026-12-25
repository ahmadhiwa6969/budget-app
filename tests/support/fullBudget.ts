import Database from 'better-sqlite3';
import { drizzle } from 'drizzle-orm/better-sqlite3';
import { migrate } from 'drizzle-orm/better-sqlite3/migrator';
import fs from 'fs';
import { createReceiptServices } from '../../src/data/receiptServices';
import type { TableName } from '../../src/data/repository';
import { createServices } from '../../src/data/services';
import { createSqliteRepository } from '../../src/data/sqliteRepository';
import { suggestMapping } from '../../src/domain/importPlan';
import { parseMoneyLover } from '../../src/domain/moneyLover';
import { rateGetter } from '../../src/domain/rates';
import { decodeText } from '../../src/domain/textDecode';
import type { Account, Category, CategoryGroup, Payee, RateEntry, Transaction } from '../../src/domain/types';
import { addPerson, writeLoan } from '../../src/features/transactions/loan';

export const BUDGET = '01900000-0000-7000-8000-0000000000a1';
export const OTHER_BUDGET = '01900000-0000-7000-8000-0000000000b1';
/** The clock of the budget below. */
export const NOW = new Date(2026, 11, 23, 12, 0);

/** An empty budget in SQLite, with the services as the app makes them. */
export async function emptyBudget(budgetId = BUDGET) {
  const db = drizzle(new Database(':memory:'));
  migrate(db, { migrationsFolder: './drizzle' });
  const repo = createSqliteRepository(db, budgetId);
  const rates = { current: [] as RateEntry[] };
  const services = createServices(repo, rateGetter(rates));
  await services.seedBudget('Home', ['Rent', 'Groceries', 'Fuel', 'Clothing', 'Travel']);
  const cat = async (name: string) => (await repo.list<Category>('categories')).find((c) => c.name === name)!.id;
  const loadRates = async () => void (rates.current = await repo.list<RateEntry>('rates'));
  return { db, repo, services, cat, loadRates };
}

/** A budget that uses every table, every column and every feature, written by the real services. */
export async function fullBudget() {
  const b = await emptyBudget();
  const { repo, services: s, cat, loadRates } = b;
  const fetchFn = (async () => ({ ok: true, json: async () => ({ rates: { IQD: 1310, EUR: 0.92, GBP: 0.79, TRY: 32.1, AED: 3.67 } }) })) as unknown as typeof fetch;

  // Rates: live ones, a manual one that was cleared and one in force.
  await s.refreshRates({ now: new Date(2026, 11, 1, 9, 0), fetchFn });
  await s.setManualRate('USD', 1_400_000, new Date(2026, 11, 2, 9, 0));
  await s.clearManualRate('USD', new Date(2026, 11, 3, 9, 0));
  await s.setManualRate('USD', 1_480_500, new Date(2026, 11, 4, 9, 0));
  await loadRates();

  const account = (name: string, type: Account['type'], currency: Account['currency'], startingBalance = 0) =>
    s.createAccount({ name, type, currency, startingBalance });
  const cash = await account('Cash', 'cash', 'IQD', 500_000);
  const card = await account('بطاقة', 'card', 'IQD');
  const dollars = await account('Dollars', 'wallet', 'USD', 123_45);
  const euros = await account('Euros', 'cash', 'EUR', 99_99);
  const ali = await account('Ali', 'liability', 'IQD', 250_000);
  const old = await account('Old', 'wallet', 'IQD', 1_000);
  await s.closeAccount(old.id);

  // Categories: groups, looks, hidden ones, every target, a merge, a delete.
  const group = await s.createGroup('Trips');
  const spare = await s.createGroup('Spare');
  await s.updateGroup(spare.id, { hidden: true });
  const targets: Category['target'][] = [
    { type: 'monthly', amount: 100_000 }, { type: 'weekly', amount: 25_000, weekday: 0 }, { type: 'by_date', amount: 900_000, date: '2027-06' },
    { type: 'refill', amount: 50_000 }, { type: 'spending_limit', amount: 75_000 },
  ];
  const trips: string[] = [];
  for (const [i, target] of targets.entries()) trips.push((await s.createCategory({ groupId: group.id, name: `Trip ${i}`, target })).id);
  await s.hideCategory(trips[4]);
  const merged = (await s.createCategory({ groupId: group.id, name: 'Merged' })).id;
  await s.reorder('categories', [...trips].reverse());

  const groceries = await cat('Groceries');
  const fuel = await cat('Fuel');
  const rta = await cat('Inflow: Ready to Assign');
  await s.assign(groceries, '2026-12', 200_000);
  await s.assign(merged, '2026-12', 10_000);
  await s.assignMany('2026-11', { [groceries]: 5_000, [fuel]: 7_000 });
  await s.moveMoney(groceries, fuel, '2026-12', 20_000);

  // Payments.
  const shop = await s.addTransaction({ accountId: cash.id, date: '2026-12-01', time: '09:05', amount: -12_500, payeeName: 'Hiwa Market', categoryId: groceries, name: 'خبز 🍞 "a", b\nc' });
  await s.addTransaction({ accountId: cash.id, date: '2026-12-02', amount: -3_000, categoryId: merged });
  const salary = await s.addTransaction({ accountId: card.id, date: '2026-12-03', amount: 1_500_000, payeeName: 'Work', categoryId: rta });
  await s.addTransaction({ accountId: cash.id, date: '2026-12-03', amount: -750 });
  await s.addTransaction({ accountId: dollars.id, date: '2026-12-04', amount: -10_01, categoryId: fuel, rateMilli: 1_333_333 });
  const gone = await s.addTransaction({ accountId: cash.id, date: '2026-12-04', amount: -1, categoryId: fuel });
  await s.deleteTransaction(gone.id);
  await s.updateTransaction(shop.id, { flag: 'flag', cleared: 'cleared' });
  const split = await s.addTransaction({
    accountId: dollars.id, date: '2026-12-05', amount: -10_00, payeeName: 'Mall',
    splits: [{ categoryId: groceries, amount: -3_33, name: 'veg' }, { categoryId: fuel, amount: -3_33 }, { categoryId: merged, amount: -3_34 }],
  });
  await s.updateTransaction(split.id, { rateMilli: 1_333_337 });
  const later = await s.addTransaction({ accountId: cash.id, date: '2026-12-06', amount: -9_000, categoryId: groceries });
  await s.replaceSplits(later.id, { amount: -9_000, splits: [{ categoryId: groceries, amount: -10_000 }, { categoryId: fuel, amount: 1_000 }] });
  await s.mergeCategories(merged, groceries);

  // Transfers: one currency with a fee, both directions of an exchange, two foreign ones, an unusable rate, edited, flagged.
  const move = (from: Account, to: Account, amount: number, more: object = {}) =>
    s.addTransfer({ fromAccountId: from.id, toAccountId: to.id, amount, date: '2026-12-07', time: '23:59', name: 'move', ...more });
  const [plain] = await move(cash, card, 40_000, { fee: 500 });
  await s.updateTransaction(plain.id, { payeeName: 'Bank' });
  await move(cash, dollars, 100_000, { receivedAmount: 67_57 });
  await move(dollars, cash, 33_33, { receivedAmount: 49_001, fee: 1_00 });
  const [exchange] = await move(euros, dollars, 10_00, { receivedAmount: 10_87 });
  await s.updateTransfer(exchange.id, { fromAccountId: euros.id, toAccountId: dollars.id, amount: 11_00, receivedAmount: 11_95, date: '2026-12-08' });
  await move(cash, dollars, 1, { receivedAmount: 100_000_00 });

  // Loans: a category, and an "I owe" account.
  const lentTo = await addPerson(repo, s, 'lent', 'Sara', 'IQD');
  const received = (_f: Account, _t: Account, amount: number) => amount;
  await writeLoan(repo, s, { kind: 'lent', amount: 20_000, accountId: cash.id, personId: lentTo, date: '2026-12-08', received });
  await writeLoan(repo, s, { kind: 'borrowed', amount: 30_000, accountId: cash.id, personId: ali.id, date: '2026-12-08', received });
  await writeLoan(repo, s, { kind: 'paidBack', amount: 5_000, accountId: cash.id, personId: ali.id, categoryId: fuel, date: '2026-12-09', received });

  // Schedules: running, ending, counted out, a transfer, one made from a payment, skipped, entered now, deleted, edited.
  const today = '2026-12-23';
  const monthly = { freq: 'month', every: 1 } as const;
  await s.createSchedule({ accountId: cash.id, categoryId: fuel, payeeName: 'Generator', amount: -15_000, rule: monthly, startDate: '2026-10-31', endDate: '2027-10-31', remind: true }, today);
  await s.createSchedule({ accountId: card.id, amount: -1_000, name: 'three times', rule: { freq: 'week', every: 1 }, startDate: '2026-12-01', maxCount: 3, remind: false }, today);
  await s.createSchedule({ accountId: cash.id, transferAccountId: ali.id, categoryId: fuel, amount: -2_000, rule: monthly, startDate: '2026-12-20', remind: false }, today);
  const fromFirst = await s.createSchedule({ accountId: card.id, categoryId: rta, payeeName: 'Work', amount: 1_500_000, rule: monthly, startDate: '2026-12-03', remind: false, firstTransactionId: salary.id }, today);
  await s.skipNext(fromFirst.id);
  const daily = await s.createSchedule({ accountId: cash.id, categoryId: groceries, amount: -250, rule: { freq: 'day', every: 2 }, startDate: '2026-12-24', maxCount: 9, remind: false }, today);
  await s.enterNow(daily.id, today);
  await s.updateSchedule(daily.id, { rule: { freq: 'year', every: 1 } }, today);
  const ended = await s.createSchedule({ accountId: cash.id, categoryId: fuel, amount: -10, rule: monthly, startDate: '2026-12-10', remind: false }, today);
  await s.deleteSchedule(ended.id);
  await s.autoEnterDue('2027-01-31');

  // Captured payments: one still to approve, a move, and one that became a move.
  const captured = { approved: false, categorySource: 'captured' } as const;
  await s.inTransaction(async (_tx, write) => {
    await write.addTransaction({ ...captured, accountId: card.id, date: '2026-12-21', time: '14:05', amount: -7_250, payeeName: 'Hiwa Market', categoryId: groceries });
    await write.addTransfer({ ...captured, fromAccountId: card.id, toAccountId: cash.id, amount: 25_000, date: '2026-12-21', time: '14:06' });
    const half = await write.addTransaction({ ...captured, accountId: card.id, date: '2026-12-21', amount: -6_000 });
    await write.replaceWithTransfer(half.id, { ...captured, fromAccountId: card.id, toAccountId: cash.id, amount: 6_000, date: '2026-12-21' });
  });

  // Money Lover: into new accounts, and into accounts that have money already (which adds a balance adjustment).
  for (const name of ['semicolon-dmy.csv', 'comma-mdy-usd.csv']) {
    const file = parseMoneyLover(decodeText(new Uint8Array(fs.readFileSync(`tests/fixtures/moneylover/${name}`))));
    const mapping = suggestMapping(file, await repo.list<Account>('accounts'), await repo.list<Category>('categories'));
    for (const w of file.wallets) if (w.currency === 'USD') mapping.wallets[w.name] = { kind: 'existing', accountId: dollars.id };
    await s.runImport(file, mapping);
  }

  // Balances: set, reconciled, revalued today.
  await s.setBalance(cash.id, 777_000, fuel, '2026-12-22');
  await s.setBalance(ali.id, -100_000, null, '2026-12-22');
  await s.reconcileAccount(cash.id, 700_000, '2026-12-22');
  await s.reconcileAccount(dollars.id, 50_00, '2026-12-22');
  await s.setManualRate('USD', 1_500_000, NOW);
  await loadRates();

  // Shortcuts and favourites, also on an account that is deleted afterwards.
  const doomed = await account('Doomed', 'cash', 'IQD', 10);
  await s.saveShortcut({ name: 'Cash → Card', fromAccountId: cash.id, toAccountId: card.id, amount: 5_000, fee: 250 });
  await s.saveShortcut({ name: 'Doomed → Cash', fromAccountId: doomed.id, toAccountId: cash.id, amount: null, fee: null });
  const hiwa = (await repo.list<Payee>('payees')).find((p) => p.name === 'Hiwa Market')!.id;
  await s.saveFavourite({ name: 'خبز', mode: 'expense', amount: 1_000, accountId: cash.id, payeeId: hiwa, categoryId: groceries, memo: 'daily' });
  await s.saveFavourite({ name: 'Pay', mode: 'income', amount: null, accountId: doomed.id, payeeId: null, categoryId: null, memo: null });
  await s.createSchedule({ accountId: doomed.id, amount: -5, rule: monthly, startDate: '2027-03-01', remind: false }, today);
  await s.deleteAccount(doomed.id);

  // Photos of receipts, one of them removed.
  const r = createReceiptServices(repo);
  for (const n of [1, 2]) await r.addReceipt({ id: `01900000-0000-7000-8000-0000000d000${n}`, transactionId: shop.id, size: 300_000, width: 1200, height: 1600 });
  await r.removeReceipt('01900000-0000-7000-8000-0000000d0002');

  // "Not a bill": by payee, by memo and by category.
  await s.dismissBill(`month|IQD|p:${hiwa}`);
  await s.dismissBill('week|USD|n:غداء | مع علي');
  await s.dismissBill(`year|IQD|c:${fuel}`);
  const [spareGroup] = (await repo.list<CategoryGroup>('category_groups')).filter((g) => g.id === spare.id);
  await s.updateGroup(spareGroup.id, { name: 'Spare 2' });
  return { ...b, ids: { cash: cash.id, card: card.id, dollars: dollars.id, ali: ali.id, groceries, fuel, rta, split: split.id, plain: plain.id, shop: shop.id, hiwa } };
}
export type FullBudget = Awaited<ReturnType<typeof fullBudget>>;

/** The rows of a transaction list that a register shows. */
export const shown = (rows: Transaction[]) => rows.filter((t) => t.kind !== 'revaluation');
export type Json = Record<TableName, Record<string, any>[]> & Record<string, any>;
