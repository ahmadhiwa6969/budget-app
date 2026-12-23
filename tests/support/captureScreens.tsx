// Every app, account, name and message wording here is invented. None of them shows how a real payment app writes.
import React from 'react';
import { act, render, waitFor } from '@testing-library/react-native';
import { captureStore } from '../../src/data/captureStore';
import type { Repository } from '../../src/data/repository';
import type { Services } from '../../src/data/services';
import type { CaptureItem } from '../../src/domain/capture/types';
import type { Account, Category, Payee, Transaction } from '../../src/domain/types';
import { DataProvider, useDataReady, useRepo, useServices } from '../../src/features/data';
import { SessionProvider } from '../../src/features/session';
import { item, NOW } from './capture';
import { testDeviceDb } from './sessionFakes';

/** Only the clock stands still; everything else runs as usual. */
export const stopClock = () =>
  jest.useFakeTimers({
    now: NOW,
    doNotFake: [
      'hrtime', 'nextTick', 'performance', 'queueMicrotask', 'requestAnimationFrame', 'cancelAnimationFrame', 'requestIdleCallback',
      'cancelIdleCallback', 'setImmediate', 'clearImmediate', 'setInterval', 'clearInterval', 'setTimeout', 'clearTimeout',
    ],
  });
/** Long enough for the next tap to count as a new one. Buttons that wait for the list to settle use real time. */
export const pause = () => jest.setSystemTime(Date.now() + 1_000);

type Out = { services?: Services; repo?: Repository };
function Ready({ out, children }: { out: Out; children: () => React.ReactNode }) {
  return useDataReady() ? <Inner out={out}>{children}</Inner> : null;
}
function Inner({ out, children }: { out: Out; children: () => React.ReactNode }) {
  out.services = useServices();
  out.repo = useRepo();
  return <>{children()}</>;
}

export type Seeded = Required<Out> & { store: ReturnType<typeof captureStore>; cat: (name: string) => string };

/**
 * A budget on this phone with Card, Wallet and Cash in IQD and Dollars in USD; the app FIB on Card and Dollars, FastPay
 * on Wallet; the payee Hiwa Market for Groceries. `ui` renders once `seed` has run.
 */
export async function mountCapture(ui: () => React.ReactNode, seed: (s: Seeded) => Promise<unknown> = async () => undefined) {
  const out: Out = {};
  const device = testDeviceDb({ 'budget.id': 'b1' });
  let isReady = false;
  const view = () => (isReady ? ui() : null);
  const tree = () => (
    <SessionProvider client={null} deviceDb={device}>
      <DataProvider>
        <Ready out={out}>{view}</Ready>
      </DataProvider>
    </SessionProvider>
  );
  const r = await render(tree());
  await waitFor(() => expect(out.services).toBeDefined());
  const { services, repo } = out as Required<Out>;
  const store = captureStore(device.opened[0]);
  let categories: Category[] = [];
  const s: Seeded = { services, repo, store, cat: (name) => categories.find((c) => c.name === name)!.id };
  await act(async () => {
    await services.seedBudget('Home', ['Groceries', 'Fuel', 'Rent']);
    categories = await repo.list<Category>('categories');
    const account = (id: string, type: Account['type'], currency: Account['currency'], sort: number) =>
      repo.upsert<Account>('accounts', { id, name: id, type, currency, closed: false, sort, icon: null });
    await account('Card', 'card', 'IQD', 0);
    await account('Wallet', 'wallet', 'IQD', 1);
    await account('Cash', 'cash', 'IQD', 2);
    await account('Dollars', 'wallet', 'USD', 3);
    await repo.upsert<Payee>('payees', { id: 'p-hiwa', name: 'Hiwa Market', defaultCategoryId: s.cat('Groceries') });
    await store.saveApps([
      { pkg: 'fib', label: 'FIB', iqdAccountId: 'Card', usdAccountId: 'Dollars' },
      { pkg: 'fast', label: 'FastPay', iqdAccountId: 'Wallet', usdAccountId: null },
    ]);
    await seed(s);
  });
  isReady = true;
  await r.rerender(tree());
  const rows = () => repo.list<Transaction>('transactions');
  return { ...s, ...r, rows, db: device.opened[0] };
}

/** A message to check: a payment of 25,000 whose wording was never taught. */
export const check = (o: Partial<CaptureItem> = {}): CaptureItem =>
  item({ status: 'check', reason: 'new_message', signedAmount: -25_000, currency: 'IQD', ...o });

/** A payment that was entered from a message and waits for approval, with its message. */
export async function entered(s: Seeded, id: string, o: { amount?: number; payeeName?: string; date?: string; text?: string | null; categoryId?: string | null } = {}) {
  const { amount = -25_000, payeeName = 'Hiwa Market', date = '2026-12-22', categoryId = s.cat('Groceries') } = o;
  await s.services.addTransaction({ id, accountId: 'Card', date, amount, payeeName, categoryId, approved: false, categorySource: 'captured' });
  await s.store.addItem(item({ id, status: 'entered', transactionId: id, signedAmount: amount, currency: 'IQD', ...(o.text !== undefined ? { text: o.text } : {}) }));
}
