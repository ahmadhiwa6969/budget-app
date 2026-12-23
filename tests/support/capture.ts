// Every message in this file is invented. None of them shows how a real payment app writes.
import { captureStore } from '../../src/data/captureStore';
import { createServices } from '../../src/data/services';
import { createSqliteRepository } from '../../src/data/sqliteRepository';
import type { CaptureItem, CaptureRule } from '../../src/domain/capture/types';
import { rateGetter } from '../../src/domain/rates';
import type { Account, Category, RateEntry, Transaction } from '../../src/domain/types';
import type { CaptureTarget } from '../../src/features/capture/drain';
import type { QueuedNotification } from '../../src/platform/notificationCapture';
import { testDeviceDb } from './sessionFakes';

export const MINUTE = 60_000;
export const HOUR = 60 * MINUTE;
/** 2026-12-22 14:05 in the time zone of the phone. */
export const POSTED = new Date(2026, 11, 22, 14, 5).getTime();
export const DATE = '2026-12-22';
/** The clock of these tests. */
export const NOW = POSTED + 5 * HOUR;

export const paid = (shop = 'Hiwa Market', amount = '25,000') => `Payment\nYou paid IQD ${amount} at ${shop}. Ref ••••••••`;
export const PAID_SHAPE = 'payment ⏎ you paid {IQD} at {name} ref #';
/** Words of the text that must appear nowhere but in the capture tables. */
export const PRIVATE = /You paid|Ref •|••••/;
export const SENT = 'Sent 25,000 IQD to my wallet';
export const SENT_SHAPE = 'sent {IQD} to my wallet';
export const RECEIVED = 'Received 25,000 IQD from my card';
export const RECEIVED_SHAPE = 'received {IQD} from my card';

let seq = 0;
/** One message in the phone's queue. Two with the same key and time are the same post. */
export const queued = (o: Partial<QueuedNotification> = {}): QueuedNotification => ({
  seq: ++seq, pkg: 'fib', key: `k${seq}`, when: o.postedAt ?? POSTED, postedAt: POSTED, text: paid(), ...o,
});

export const rule = (o: Partial<CaptureRule> = {}): CaptureRule => ({
  id: `r-${o.pkg ?? 'fib'}-${o.shape ?? PAID_SHAPE}`, pkg: 'fib', shape: PAID_SHAPE, action: 'spent', amountIndex: 0, currency: 'IQD',
  reading: 'plain', payeeId: null, otherAccountId: null, ...o,
});

export const item = (o: Partial<CaptureItem> = {}): CaptureItem => ({
  id: 'i1', pkg: 'fib', postedAt: POSTED, text: paid(), status: 'waiting', reason: null, detail: null, signedAmount: null,
  currency: null, transactionId: null, keepBoth: false, ...o,
});

/** A budget with two apps: FIB on Card and Dollars, FastPay on Wallet. Hiwa Market is a payee for Groceries. */
export async function captureSetup() {
  const db = await testDeviceDb().open();
  const repo = createSqliteRepository(db, 'b1');
  const rates = { current: [] as RateEntry[] };
  const services = createServices(repo, rateGetter(rates));
  await services.seedBudget('Home', ['Groceries', 'Fuel', 'Rent']);
  const categories = await repo.list<Category>('categories');
  const cat = (name: string) => categories.find((c) => c.name === name)!.id;
  const account = (id: string, type: Account['type'], currency: Account['currency']) =>
    repo.upsert<Account>('accounts', { id, name: id, type, currency, closed: false, sort: 0, icon: null });
  await account('Card', 'card', 'IQD');
  await account('Wallet', 'wallet', 'IQD');
  await account('Dollars', 'wallet', 'USD');
  await account('Loan', 'liability', 'IQD');
  const payee = await repo.upsert<{ id: string; name: string; defaultCategoryId: string | null }>('payees', {
    id: 'p-hiwa', name: 'Hiwa Market', defaultCategoryId: cat('Groceries'),
  } as any);
  const store = captureStore(db);
  await store.saveApps([
    { pkg: 'fib', label: 'FIB', iqdAccountId: 'Card', usdAccountId: 'Dollars' },
    { pkg: 'fast', label: 'FastPay', iqdAccountId: 'Wallet', usdAccountId: null },
  ]);
  const target: CaptureTarget = { repo, services, db, budgetId: 'b1' };
  const rows = () => repo.list<Transaction>('transactions');
  const stored = (id: string) => repo.getIncludingDeleted<Transaction>('transactions', id);
  const balance = async (accountId: string) => (await rows()).filter((t) => t.accountId === accountId).reduce((s, t) => s + t.amount, 0);
  const setRate = (rateMilli: number) => (rates.current = [{ currency: 'USD', rateMilli, source: 'manual', effectiveAt: '2026-12-01T00:00:00.000Z', deleted: false } as RateEntry]);
  return { db, repo, services, store, target, cat, payee, rows, stored, balance, setRate };
}
export type CaptureSetup = Awaited<ReturnType<typeof captureSetup>>;
