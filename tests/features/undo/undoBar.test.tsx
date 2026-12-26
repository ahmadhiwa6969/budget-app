// The bar over the real app: on the screen that the owner lands on after a deletion.
import React from 'react';
import { AccessibilityInfo, AppState, type AppStateStatus, BackHandler, StyleSheet } from 'react-native';
import { act, fireEvent, renderRouter, screen, waitFor, within } from 'expo-router/testing-library';
import { router } from 'expo-router';
import { testDeviceDb } from '../../support/sessionFakes';

const BOTTOM = 48;
let mockDriver: any = null;
let mockLock = 0;

jest.mock('react-native-safe-area-context', () => {
  const lib = require('react-native-safe-area-context/jest/mock').default;
  const { createElement } = require('react');
  const metrics = { frame: { x: 0, y: 0, width: 360, height: 780 }, insets: { top: 31, bottom: 48, left: 0, right: 0 } };
  return {
    ...lib,
    initialWindowMetrics: metrics,
    useSafeAreaInsets: () => metrics.insets,
    SafeAreaProvider: ({ children }: any) => createElement(lib.SafeAreaProvider, { initialMetrics: metrics }, children),
  };
});
let mockDims = { width: 360, height: 780, scale: 1, fontScale: 1 };
jest.mock('react-native/Libraries/Utilities/useWindowDimensions', () => ({ __esModule: true, default: () => mockDims }));
let mockLift = 0;
jest.mock('../../../src/ui/components/KeyboardSpace', () => ({ ...jest.requireActual('../../../src/ui/components/KeyboardSpace'), useKeyboardLift: () => mockLift }));
jest.mock('../../../src/platform/supabase', () => ({ supabase: null, isSupabaseConfigured: false }));
jest.mock('../../../src/data/deviceDb', () => ({
  get deviceDbDriver() {
    return mockDriver;
  },
}));
jest.mock('../../../src/platform/widgets', () => ({ widgetsAvailable: false, clearAll: jest.fn(async () => {}) }));
jest.mock('../../../src/platform/fx', () => ({ fetchLiveRates: jest.fn(async () => ({})) }));
jest.mock('expo-local-authentication', () => ({
  SecurityLevel: { NONE: 0 },
  getEnrolledLevelAsync: jest.fn(async () => mockLock),
  authenticateAsync: jest.fn(async () => ({ success: false })),
}));

import { createServices, type Services } from '../../../src/data/services';
import { createSqliteRepository } from '../../../src/data/sqliteRepository';
import type { Repository } from '../../../src/data/repository';
import { today } from '../../../src/data/serviceUtils';
import type { Transaction } from '../../../src/domain/types';
import { currentUndo, withUndo, endUndo, takeUndo } from '../../../src/features/undo/undoOffer';

let services: Services;
let repo: Repository;
let ids: { cash: string; card: string; tx: string };
const seed = async (db: any) => {
  repo = createSqliteRepository(db, 'b1');
  services = createServices(repo, () => 1000);
  await services.seedBudget('Home', ['Groceries']);
  const make = (name: string) => services.createAccount({ name, type: 'cash', currency: 'IQD', startingBalance: 0 });
  const [cash, card] = [await make('Cash'), await make('Card')];
  const [tx] = await services.addTransfer({ fromAccountId: cash.id, toAccountId: card.id, amount: 40_000, fee: 500, date: today() });
  ids = { cash: cash.id, card: card.id, tx: tx.id };
};
const routes = () => ({
  _layout: require('../../../app/_layout').default,
  index: require('../../../app/index').default,
  add: require('../../../app/add').default,
  search: require('../../../app/search').default,
  '(tabs)/_layout': require('../../../app/(tabs)/_layout').default,
  '(tabs)/plan': require('../../../app/(tabs)/plan').default,
  '(tabs)/accounts/_layout': require('../../../app/(tabs)/accounts/_layout').default,
  '(tabs)/accounts/index': require('../../../app/(tabs)/accounts/index').default,
  '(tabs)/accounts/[id]': require('../../../app/(tabs)/accounts/[id]').default,
  '(tabs)/reports': require('../../../app/(tabs)/reports').default,
  '(tabs)/more': require('../../../app/(tabs)/more').default,
});

let onState: ((s: AppStateStatus) => void)[] = [];
async function open(url = '/plan') {
  mockDriver = testDeviceDb({ 'budget.id': 'b1' }, seed);
  const view = await renderRouter(routes(), { initialUrl: url });
  await waitFor(() => expect(screen).toHavePathname(url));
  return view;
}
const bar = () => screen.queryByTestId('undo-bar');
const bottom = () => (StyleSheet.flatten(screen.getByTestId('undo-place').props.style) as { bottom: number }).bottom;
const remove = async (undo?: () => Promise<void>) =>
  act(() =>
    withUndo([ids.tx], async () => {
      const deletion = await services.deleteTransaction(ids.tx);
      return undo ?? (() => services.undoDeletion(deletion));
    }),
  );
const live = async () => (await repo.list<Transaction>('transactions')).map((t) => t.id);

let announced: jest.SpyInstance;
beforeEach(() => {
  mockLock = 0;
  mockLift = 0;
  mockDims = { ...mockDims, width: 360, height: 780 };
  onState = [];
  jest.spyOn(AppState, 'addEventListener').mockImplementation((type, cb) => {
    if (type === 'change') onState.push(cb as never);
    return { remove: () => (onState = onState.filter((x) => x !== (cb as never))) } as never;
  });
  announced = jest.spyOn(AccessibilityInfo, 'announceForAccessibility').mockImplementation(() => {});
});
afterEach(async () => {
  await act(async () => endUndo());
  jest.restoreAllMocks();
});

test('from the form: it asks, deletes, and the register that comes back offers Undo', async () => {
  await open('/accounts');
  await act(async () => router.push(`/accounts/${ids.cash}`));
  await fireEvent.press(await screen.findByRole('button', { name: /Transfer.*Card/ }));
  await fireEvent.press(await screen.findByRole('button', { name: 'Delete' }));
  expect(await screen.findByText('Delete this transaction?')).toBeTruthy();
  expect(screen.queryByText(/brought back/)).toBeNull();
  const before = await live();
  await fireEvent.press(screen.getByRole('button', { name: 'Delete transaction' }));
  expect(await screen.findByText('Payment deleted')).toBeTruthy();
  expect(screen).toHavePathname(`/accounts/${ids.cash}`);
  expect(await live()).toHaveLength(before.length - 2);
  expect(announced).toHaveBeenCalledWith('Payment deleted. Undo is at the bottom of the screen.');
  await fireEvent.press(screen.getByRole('button', { name: 'Undo' }));
  await waitFor(() => expect(bar()).toBeNull());
  expect((await live()).sort()).toEqual(before.sort());
  expect(announced).toHaveBeenLastCalledWith('Payment brought back.');
});

test('clear of the tab bar, the Add button, the navigation bar and the keyboard', async () => {
  await open('/plan');
  await screen.findByRole('button', { name: 'Add transaction' });
  await remove();
  const tabs = 49 + BOTTOM;
  expect(bottom()).toBeGreaterThanOrEqual(tabs + 20 + 56); // above the Add button
  await act(async () => router.navigate('/reports'));
  expect(bottom()).toBeGreaterThan(tabs);
  expect(bottom()).toBeLessThan(tabs + 30);
  await act(async () => router.push('/search'));
  expect(bottom()).toBeGreaterThan(BOTTOM);
  expect(bottom()).toBeLessThan(BOTTOM + 30);
  mockLift = 300;
  await act(async () => router.setParams({ x: '1' }));
  expect(bottom()).toBeGreaterThan(300 + BOTTOM);
});

test('not on the form of the next payment, and back after it', async () => {
  await open('/plan');
  await screen.findByRole('button', { name: 'Add transaction' });
  await remove();
  expect(bar()).toBeTruthy();
  await act(async () => router.push('/add'));
  expect(bar()).toBeNull();
  await act(async () => router.back());
  expect(bar()).toBeTruthy();
});

test('says when it fails, and can be tried again; what can never work can only be closed', async () => {
  await open('/reports');
  const undo = jest.fn().mockRejectedValueOnce(new Error('Failed query: insert into … -40000')).mockResolvedValueOnce(undefined);
  await remove(undo);
  await fireEvent.press(screen.getByRole('button', { name: 'Undo' }));
  expect(await screen.findByText("The payment couldn't be brought back.")).toBeTruthy();
  expect(announced).toHaveBeenLastCalledWith("The payment couldn't be brought back.");
  await fireEvent.press(screen.getByRole('button', { name: 'Try again' }));
  await waitFor(() => expect(bar()).toBeNull());
  expect(undo).toHaveBeenCalledTimes(2);

  await act(async () => services.undoDeletion(await services.deleteTransaction((await live())[0]))); // leave the budget as it is
  const { UndoRefused } = require('../../../src/data/deletion');
  await act(() => withUndo(['x'], async () => async () => Promise.reject(new UndoRefused('Card is closed now.'))));
  await fireEvent.press(screen.getByRole('button', { name: 'Undo' }));
  expect(await screen.findByText('Card is closed now.')).toBeTruthy();
  expect(screen.queryByRole('button', { name: 'Try again' })).toBeNull();
  await fireEvent.press(screen.getByRole('button', { name: 'OK' }));
  expect(bar()).toBeNull();
});

test('many payments: its own words, for each thing that can come of it', async () => {
  await open('/reports');
  const { manyWords } = require('../../../src/features/many/words');
  const words = manyWords('delete', 12);
  const undo = jest.fn().mockRejectedValueOnce(new Error('x')).mockResolvedValueOnce(undefined);
  await act(() => withUndo(['x'], async () => ({ undo, words })));
  expect(screen.getByText('12 payments deleted')).toBeTruthy();
  await fireEvent.press(screen.getByRole('button', { name: 'Undo' }));
  expect(await screen.findByText("The payments couldn't be brought back.")).toBeTruthy();
  await fireEvent.press(screen.getByRole('button', { name: 'Try again' }));
  await waitFor(() => expect(bar()).toBeNull());
  expect(announced).toHaveBeenLastCalledWith('12 payments brought back.');
  await act(() => withUndo(['x'], async () => ({ undo: async () => "10 payments are back. 2 can't be: Card is closed now.", words })));
  await fireEvent.press(screen.getByRole('button', { name: 'Undo' }));
  expect(await screen.findByText("10 payments are back. 2 can't be: Card is closed now.")).toBeTruthy();
  await fireEvent.press(screen.getByRole('button', { name: 'OK' }));
  expect(bar()).toBeNull();
});

test('stands above a bar at the bottom of the screen in front, for as long as that is there', async () => {
  const { coverBottom } = require('../../../src/features/undo/undoOffer');
  await open('/search');
  await remove();
  const free = bottom();
  let uncover = () => {};
  await act(async () => void (uncover = coverBottom(64)));
  expect(bottom()).toBe(free + 64);
  await act(async () => uncover());
  expect(bottom()).toBe(free);
});

test('an earlier payment that could not be brought back is called so, and each message is read out', async () => {
  await open('/reports');
  announced.mockClear();
  let fail: (e: Error) => void = () => {};
  await act(() => withUndo(['a'], async () => () => new Promise<void>((_, no) => (fail = no))));
  await act(async () => void takeUndo());
  await act(() => withUndo(['b'], async () => async () => {}));
  await act(() => withUndo(['c'], async () => async () => {}));
  expect(announced.mock.calls.filter(([t]) => t.startsWith('Payment deleted'))).toHaveLength(3);
  await act(async () => fail(new Error('no')));
  expect(screen.getByText('Payment deleted')).toBeTruthy();
  await fireEvent.press(screen.getByRole('button', { name: 'Undo' }));
  expect(await screen.findByText("The earlier payment couldn't be brought back.")).toBeTruthy();
  expect(announced).toHaveBeenLastCalledWith("The earlier payment couldn't be brought back.");
  await fireEvent.press(screen.getByRole('button', { name: 'Close' }));
  expect(bar()).toBeNull();
});

test('Back just after the return does nothing while the app decides about its lock, and leaves it when that takes long', async () => {
  const listeners: (() => boolean | null | undefined)[] = [];
  jest.spyOn(BackHandler, 'addEventListener').mockImplementation((_, l) => {
    listeners.push(l as never);
    return { remove: () => void listeners.splice(listeners.indexOf(l as never), 1) };
  });
  await open('/reports');
  const exit = jest.spyOn(BackHandler, 'exitApp').mockImplementation(() => {});
  const auth = require('expo-local-authentication');
  let decide: (level: number) => void = () => {};
  auth.getEnrolledLevelAsync.mockImplementationOnce(() => new Promise((yes) => (decide = yes)));
  const start = performance.now();
  const clock = jest.spyOn(performance, 'now').mockReturnValue(start);
  await act(async () => onState.forEach((cb) => cb('background')));
  await act(async () => onState.forEach((cb) => cb('active')));
  const press = () => act(async () => void [...listeners].reverse().some((l) => l()));
  await press();
  expect(exit).not.toHaveBeenCalled();
  clock.mockReturnValue(start + 2_100);
  await press();
  expect(exit).toHaveBeenCalledTimes(1);
  await act(async () => decide(0));
  expect(screen).toHavePathname('/reports');
});

test('nothing of it shows over the app lock', async () => {
  await open('/reports');
  await remove();
  expect(bar()).toBeTruthy();
  mockLock = 2;
  const now = Date.now();
  await act(async () => onState.forEach((cb) => cb('background')));
  const clock = jest.spyOn(Date, 'now').mockReturnValue(now + 61_000);
  await act(async () => onState.forEach((cb) => cb('active')));
  expect(await screen.findByText('Budget is locked')).toBeTruthy();
  expect(bar()).toBeNull();
  clock.mockRestore();
});

test('it ends when the app goes from the budget by itself', async () => {
  const view = await open('/reports');
  await remove();
  expect(currentUndo()).not.toBeNull();
  await act(async () => view.unmount());
  expect(currentUndo()).toBeNull();
});

test('in the wide layout it stands above the Add button too, and is not as wide as the window', async () => {
  mockDims = { ...mockDims, width: 1280, height: 800 };
  await open('/plan');
  await screen.findByTestId('side-nav');
  await remove();
  expect(bottom()).toBeGreaterThanOrEqual(BOTTOM + 20 + 56);
  expect(StyleSheet.flatten(within(screen.getByTestId('undo-place')).getByTestId('undo-bar').props.style)).toMatchObject({ maxWidth: 440 });
});
