// The way back from the check form in the real router. Every app, name and message wording here is invented.
import { Stack, router } from 'expo-router';
import { act, fireEvent, renderRouter, screen, waitFor } from 'expo-router/testing-library';
import React from 'react';
import { Text } from 'react-native';
import { captureStore } from '../../../src/data/captureStore';
import { createServices } from '../../../src/data/services';
import { createSqliteRepository } from '../../../src/data/sqliteRepository';
import type { Account, Category, Payee } from '../../../src/domain/types';
import * as actions from '../../../src/features/capture/actions';
import { DataProvider, useDataReady } from '../../../src/features/data';
import { SessionProvider } from '../../../src/features/session';
import { check, pause, stopClock } from '../../support/captureScreens';
import { testDeviceDb } from '../../support/sessionFakes';

jest.mock('../../../src/platform/notificationCapture', () => ({
  captureAvailable: true,
  readCaptureQueue: async () => [],
  ackCaptureQueue: async () => {},
}));
jest.mock('../../../src/platform/fx', () => ({ fetchLiveRates: jest.fn(async () => ({})) }));
beforeEach(() => void stopClock());
afterEach(() => {
  jest.restoreAllMocks();
  jest.useRealTimers();
});

async function seed(db: any) {
  const repo = createSqliteRepository(db, 'b1');
  await createServices(repo, () => 1000).seedBudget('Home', ['Groceries']);
  const [groceries] = await repo.list<Category>('categories', { name: 'Groceries' });
  await repo.upsert<Account>('accounts', { id: 'Card', name: 'Card', type: 'card', currency: 'IQD', closed: false, sort: 0, icon: null });
  await repo.upsert<Payee>('payees', { id: 'p', name: 'Hiwa Market', defaultCategoryId: groceries.id });
  const store = captureStore(db);
  await store.saveApps([{ pkg: 'fib', label: 'FIB', iqdAccountId: 'Card', usdAccountId: null }]);
  await store.addItem(check());
}
const Shell = () => (useDataReady() ? <Stack screenOptions={{ headerShown: false }} /> : null);
const Root = () => (
  <SessionProvider client={null} deviceDb={testDeviceDb({ 'budget.id': 'b1' }, seed)}>
    <DataProvider>
      <Shell />
    </DataProvider>
  </SessionProvider>
);

/** Plan, then the list, then the form of a message, whose Save has been pressed and takes long. */
async function saving() {
  let end!: (e?: Error) => void;
  jest.spyOn(actions, 'saveCapture').mockImplementation(() => new Promise((ok, no) => (end = (e) => (e ? no(e) : ok()))));
  const page = (name: string) => () => <Text>{name}</Text>;
  await renderRouter(
    { _layout: Root, index: page('Plan'), other: page('Other'), 'captured/index': page('The list'), 'captured/[id]': require('../../../app/captured/[id]').default },
    { initialUrl: '/' },
  );
  await screen.findByText('Plan');
  await act(async () => router.push('/captured'));
  await act(async () => router.push('/captured/i1'));
  await waitFor(() => expect(screen.getByRole('button', { name: 'Save' })).toBeEnabled());
  pause();
  await fireEvent.press(screen.getByRole('button', { name: 'Save' }));
  return { end: async (e?: Error) => act(async () => end(e)) };
}
/** The router's test tools stop the clock. */
const settled = () => act(async () => void (await jest.advanceTimersByTimeAsync(1_000)));

test('a save that ends goes back to the list', async () => {
  const { end } = await saving();
  await end();
  await waitFor(() => expect(screen).toHavePathname('/captured'));
});

test("the phone's Back during a save: the list stays when the save ends", async () => {
  const { end } = await saving();
  await act(async () => router.back()); // what the router does with it
  expect(screen).toHavePathname('/captured');
  await end();
  await settled();
  expect(screen).toHavePathname('/captured');
});

test('another screen was opened during a save: that one stays, and the form is gone behind it', async () => {
  const { end } = await saving();
  await act(async () => router.push('/other'));
  await end();
  await settled();
  expect(screen).toHavePathname('/other');
  await act(async () => router.back());
  await waitFor(() => expect(screen).toHavePathname('/captured'));
});
