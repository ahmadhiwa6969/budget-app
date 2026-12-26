// Choosing many payments over the real app: the lists that have it, what is chosen, the two actions, and Back.
import React from 'react';
import { AccessibilityInfo, BackHandler, StyleSheet } from 'react-native';
import { router } from 'expo-router';
import { act, fireEvent, renderRouter, screen, waitFor, within } from 'expo-router/testing-library';
import { testDeviceDb } from '../../support/sessionFakes';

let mockDriver: any = null;
jest.mock('../../../src/platform/supabase', () => ({ supabase: null, isSupabaseConfigured: false }));
jest.mock('../../../src/data/deviceDb', () => ({
  get deviceDbDriver() {
    return mockDriver;
  },
}));
let mockDims = { width: 360, height: 780, scale: 1, fontScale: 1 };
jest.mock('react-native/Libraries/Utilities/useWindowDimensions', () => ({ __esModule: true, default: () => mockDims }));
jest.mock('../../../src/platform/widgets', () => ({ widgetsAvailable: false, clearAll: jest.fn(async () => {}) }));
jest.mock('../../../src/platform/fx', () => ({ fetchLiveRates: jest.fn(async () => ({})) }));
jest.mock('expo-local-authentication', () => ({
  SecurityLevel: { NONE: 0 },
  getEnrolledLevelAsync: jest.fn(async () => 0),
  authenticateAsync: jest.fn(async () => ({ success: false })),
}));
let mockPainted: Promise<void> | null = null;
jest.mock('../../../src/ui/painted', () => ({ painted: () => mockPainted ?? Promise.resolve() }));

import type { Repository } from '../../../src/data/repository';
import { createServices, type Services } from '../../../src/data/services';
import { today } from '../../../src/data/serviceUtils';
import { createSqliteRepository } from '../../../src/data/sqliteRepository';
import type { Category, Transaction } from '../../../src/domain/types';
import { endUndo } from '../../../src/features/undo/undoOffer';

let services: Services;
let repo: Repository;
let db: any;
let ids: Record<'cash' | 'card' | 'bread' | 'milk' | 'fuel' | 'split' | 'move' | 'locked' | 'usd', string>;
let categories: Category[];
const cat = (name: string) => categories.find((c) => c.name === name)!.id;
let extra = 0;

const seed = async (store: any) => {
  db = store;
  repo = createSqliteRepository(store, 'b1');
  services = createServices(repo, () => 1000);
  await services.seedBudget('Home', ['Groceries', 'Fuel']);
  categories = await repo.list<Category>('categories');
  const make = (name: string, currency: 'IQD' | 'USD' = 'IQD') => services.createAccount({ name, type: 'cash', currency, startingBalance: 100 });
  const [cash, card, dollars] = [await make('Cash'), await make('Card'), await make('Dollars', 'USD')];
  const add = async (payeeName: string, amount: number, over = {}) => (await services.addTransaction({ accountId: cash.id, date: today(), amount, payeeName, ...over })).id;
  ids = {
    cash: cash.id,
    card: card.id,
    bread: await add('Bakery', -1_000),
    milk: await add('Dairy', -2_000, { categoryId: cat('Groceries') }),
    fuel: await add('Station', -30_000, { categoryId: cat('Fuel') }),
    split: await add('Market', -5_000, { splits: [{ categoryId: cat('Groceries'), amount: -4_000 }, { categoryId: cat('Fuel'), amount: -1_000 }] }),
    move: (await services.addTransfer({ fromAccountId: cash.id, toAccountId: card.id, amount: 40_000, date: today() }))[0].id,
    locked: await add('Rent office', -9_000, { categoryId: cat('Fuel') }),
    usd: await add('Online', -12_50, { accountId: dollars.id }),
  };
  await services.updateTransaction(ids.milk, { cleared: 'cleared' });
  await services.updateTransaction(ids.locked, { cleared: 'reconciled' });
  await repo.upsertMany<Transaction>('transactions', Array.from({ length: extra }, (_, i) => ({ accountId: cash.id, date: '2026-01-05', amount: -10 - i, amountIqd: -10 - i, name: `Old ${i}` }) as Transaction));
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

let backs: (() => boolean | null | undefined)[] = [];
const back = () => act(async () => void [...backs].reverse().some((l) => l()));
const button = (name: string | RegExp) => screen.getByRole('button', { name });
const press = (name: string | RegExp) => fireEvent.press(button(name));
const row = (id: string) => within(screen.getByTestId(`tx-${id}`));
const box = (name: RegExp) => screen.getByRole('checkbox', { name });
const bar = () => screen.queryByTestId('choice-bar');
const live = async () => (await repo.list<Transaction>('transactions')).map((t) => t.id);
const get = async (id: string) => (await repo.get<Transaction>('transactions', id))!;

async function open(url: string, more = 0) {
  extra = more;
  mockDriver = testDeviceDb({ 'budget.id': 'b1' }, seed);
  const view = await renderRouter(routes(), { initialUrl: '/accounts' });
  await waitFor(() => expect(screen).toHavePathname('/accounts'));
  await act(async () => router.push((url === 'cash' ? `/accounts/${ids.cash}` : url) as never));
  await waitFor(() => expect(screen.getAllByText('Bakery').length).toBeGreaterThan(0));
  return view;
}

let announced: jest.SpyInstance;
beforeEach(() => {
  mockPainted = null;
  mockDims = { ...mockDims, width: 360, height: 780 };
  backs = [];
  jest.spyOn(BackHandler, 'addEventListener').mockImplementation((_, l) => {
    backs.push(l as never);
    return { remove: () => void backs.splice(backs.indexOf(l as never), 1) };
  });
  announced = jest.spyOn(AccessibilityInfo, 'announceForAccessibility').mockImplementation(() => {});
});
afterEach(async () => {
  await act(async () => endUndo());
  jest.restoreAllMocks();
});

test('a long press on a row starts choosing with it; then a tap marks, and nothing opens or is cleared', async () => {
  await open('cash');
  expect(screen.queryByRole('checkbox')).toBeNull();
  await fireEvent(button(/^Bakery/), 'longPress');
  expect(screen.getByText('1 selected')).toBeTruthy();
  expect(box(/^Bakery/)).toBeChecked();
  expect(box(/^Dairy/)).not.toBeChecked();
  expect(screen.queryByRole('button', { name: /Mark/ })).toBeNull(); // the clearing dots rest, and no one hears of them
  expect(screen.queryByLabelText(/^Mark (un)?cleared$/, { includeHiddenElements: true })).toBeNull();
  await fireEvent.press(box(/^Dairy/));
  expect(screen.getByText('2 selected')).toBeTruthy();
  await fireEvent.press(row(ids.fuel).getByTestId('mark', { includeHiddenElements: true }));
  expect(screen.getByText('3 selected')).toBeTruthy();
  await fireEvent.press(box(/^Bakery/));
  expect(screen.getByText('2 selected')).toBeTruthy();
  expect(screen).toHavePathname(`/accounts/${ids.cash}`);
  expect((await get(ids.fuel)).cleared).toBe('uncleared');
  await press('Close selection');
  expect(screen.queryByRole('checkbox')).toBeNull();
  expect(bar()).toBeNull();
  await press(/^Bakery/);
  await waitFor(() => expect(screen).toHavePathname('/add'));
});

test('Select in the header starts with nothing chosen: both actions wait for a row', async () => {
  await open('cash');
  await press('Select');
  expect(screen.getByText('0 selected')).toBeTruthy();
  expect(button('Category')).toBeDisabled();
  expect(button('Delete')).toBeDisabled();
  await fireEvent.press(box(/^Bakery/));
  expect(button('Delete')).toBeEnabled();
});

test('Select all takes all rows of the filter, also those not drawn; another filter or search drops the marks of what it hides, for good', async () => {
  await open('cash', 90);
  await press('Uncleared');
  await press('Select');
  await press('Select all');
  expect(screen.getByText('94 selected')).toBeTruthy(); // not Dairy, which is cleared, nor the reconciled one
  expect(screen.getAllByRole('checkbox').length).toBeLessThan(94);
  expect(button('Select all')).toBeDisabled();
  await press('All');
  expect(screen.getByText('94 selected')).toBeTruthy();
  expect(box(/^Dairy/)).not.toBeChecked();
  await fireEvent.changeText(screen.getByLabelText('Search transactions'), 'Bak');
  expect(screen.getByText('1 selected')).toBeTruthy();
  await fireEvent.changeText(screen.getByLabelText('Search transactions'), '');
  expect(screen.getByText('1 selected')).toBeTruthy();
  expect(box(/^Station/)).not.toBeChecked();
});

test("the phone's Back ends choosing first, and then leaves", async () => {
  await open('cash');
  await fireEvent(button(/^Bakery/), 'longPress');
  await back();
  expect(screen.queryByText('1 selected')).toBeNull();
  expect(screen).toHavePathname(`/accounts/${ids.cash}`);
  await back();
  expect(screen).toHavePathname('/accounts');
});

test('Delete says how many, the total of each currency, what goes whole and what stays; Undo brings all of it back', async () => {
  await open('/search');
  const before = await repo.list<Transaction>('transactions');
  await press('Select');
  await press('Select all');
  expect(screen.getByText('10 selected')).toBeTruthy(); // 7 payments, for a transfer is listed once, and 3 starting balances
  await press('Delete');
  expect(screen.getByText('Delete 6 payments?')).toBeTruthy();
  expect(screen.getByText('Total: IQD −38,000 and USD −12.50')).toBeTruthy();
  expect(screen.getByText('1 transfer of IQD 40,000 goes from both accounts.')).toBeTruthy();
  expect(screen.getByText('1 reconciled payment stays: open it to delete it.')).toBeTruthy();
  expect(screen.getByText('3 automatic adjustments stay.')).toBeTruthy();
  await press('Cancel');
  expect(await live()).toHaveLength(before.length);
  await press('Delete');
  await press('Delete 6 payments');
  expect(await screen.findByText('6 payments deleted')).toBeTruthy();
  expect(screen.queryByText(/selected$/)).toBeNull();
  expect((await live()).sort()).toEqual(before.filter((t) => t.id === ids.locked || t.kind === 'adjustment').map((t) => t.id).sort());
  await press('Undo');
  await waitFor(() => expect(screen.queryByTestId('undo-bar')).toBeNull());
  expect((await live()).sort()).toEqual(before.map((t) => t.id).sort());
  expect(announced).toHaveBeenLastCalledWith('6 payments brought back.');
});

test('one half of a transfer: one payment, deleted in both accounts', async () => {
  await open('cash');
  await fireEvent(button(/^Transfer.*Card/), 'longPress');
  await press('Delete');
  expect(screen.getByText('Delete 1 payment?')).toBeTruthy();
  expect(screen.queryByText(/^Total/)).toBeNull();
  await press('Delete 1 payment');
  expect(await screen.findByText('1 payment deleted')).toBeTruthy();
  expect((await repo.list<Transaction>('transactions')).filter((t) => t.kind === 'transfer')).toEqual([]);
});

test('Category says beforehand what it leaves alone, changes the rest and teaches the payees; Undo', async () => {
  await open('cash');
  await press('Select');
  await press('Select all');
  await press('Category');
  const picker = within(screen.getByTestId('category-picker'));
  expect(picker.getByText('Category for 4 payments')).toBeTruthy();
  expect(picker.getByText('1 transfer stays: it has no category.')).toBeTruthy();
  expect(picker.getByText('1 split payment stays: each part has its own category.')).toBeTruthy();
  expect(picker.getByText('1 automatic adjustment stays.')).toBeTruthy();
  expect(picker.getByText('1 reconciled payment changes too: its amount stays.')).toBeTruthy();
  expect(picker.queryByRole('button', { name: 'Ready to Assign' })).toBeNull();
  await fireEvent.changeText(picker.getByLabelText('Search categories'), 'fuel');
  await fireEvent.press(picker.getByRole('button', { name: 'Fuel' }));
  expect(await screen.findByText('2 payments changed')).toBeTruthy(); // two had it already
  for (const id of [ids.bread, ids.milk, ids.fuel, ids.locked]) expect((await get(id)).categoryId).toBe(cat('Fuel'));
  await press('Undo');
  await waitFor(() => expect(screen.queryByTestId('undo-bar')).toBeNull());
  expect((await get(ids.bread)).categoryId).toBeNull();
  expect((await get(ids.milk)).categoryId).toBe(cat('Groceries'));
});

test('the payments change while the question is open: it always says what it will do now', async () => {
  await open('cash');
  for (const name of [/^Bakery/, /^Dairy/, /^Station/]) await (name.test('Bakery') ? fireEvent(button(name), 'longPress') : fireEvent.press(box(name)));
  await press('Delete');
  expect(screen.getByText('Delete 3 payments?')).toBeTruthy();
  await act(async () => void (await services.deleteTransaction(ids.bread)));
  expect(await screen.findByText('Delete 2 payments?')).toBeTruthy();
  await act(async () => void (await services.updateTransaction(ids.milk, { cleared: 'reconciled' })));
  await act(async () => void (await services.updateTransaction(ids.fuel, { amount: -31_000 })));
  expect(await screen.findByText('Delete 1 payment?')).toBeTruthy();
  expect(screen.getByText('Total: IQD −31,000')).toBeTruthy();
  expect(screen.getByText('1 reconciled payment stays: open it to delete it.')).toBeTruthy();
  await press('Delete 1 payment');
  expect(await screen.findByText('1 payment deleted')).toBeTruthy();
  const left = await live();
  expect([ids.bread, ids.milk, ids.fuel].map((id) => left.includes(id))).toEqual([false, true, false]);
});

test('a payment of a debt: it says that its category is chosen in the form', async () => {
  await open('cash');
  await act(async () => {
    const debt = await services.createAccount({ name: 'Laptop', type: 'liability', currency: 'IQD', startingBalance: 0 });
    await services.addTransfer({ fromAccountId: ids.cash, toAccountId: debt.id, amount: 500, date: today(), categoryId: cat('Fuel') });
  });
  await fireEvent(button(/^Fuel, .*500/), 'longPress');
  await press('Category');
  expect(screen.getByText('1 transfer with an “I owe” account stays: open it to choose its category.')).toBeTruthy();
});

test('a long press on the lock of a reconciled row chooses it, and a tap there does nothing', async () => {
  await open('cash');
  const lock = screen.getByRole('image', { name: 'Reconciled' });
  await fireEvent.press(lock);
  expect(screen.queryByText(/selected$/)).toBeNull();
  expect((await get(ids.locked)).cleared).toBe('reconciled');
  await fireEvent(lock, 'longPress');
  expect(await screen.findByText('1 selected')).toBeTruthy();
  expect(box(/^Rent office/)).toBeChecked();
});

test('while choosing, what changes the account waits', async () => {
  await open('cash');
  const names = ['Set balance', 'Reconcile'];
  for (const name of names) expect(button(name)).toBeEnabled();
  await press('Select');
  for (const name of names) expect(button(name)).toBeDisabled();
  await press('Close selection');
  for (const name of names) expect(button(name)).toBeEnabled();
});

test('payments that wait for approval: it says that they are approved', async () => {
  await open('cash');
  await act(async () => void (await services.addTransaction({ accountId: ids.cash, date: today(), amount: -70, payeeName: 'Kiosk', approved: false, categorySource: 'captured' })));
  await fireEvent(button(/^Kiosk/), 'longPress');
  await press('Category');
  expect(screen.getByText('1 payment that waits for approval is approved.')).toBeTruthy();
});

test('Needs a category: the same, and the changed rows leave the list', async () => {
  await open('/accounts?filter=needs-category');
  await fireEvent(button(/^Bakery/), 'longPress');
  await press('Select all');
  expect(screen.getByText('2 selected')).toBeTruthy();
  await press('Category');
  await fireEvent.changeText(screen.getByLabelText('Search categories'), 'groc');
  await fireEvent.press(within(screen.getByTestId('category-picker')).getByRole('button', { name: 'Groceries' }));
  expect(await screen.findByText('2 payments changed')).toBeTruthy();
  expect(await screen.findByText('Everything has a category.')).toBeTruthy();
});

test('when an action can do nothing with the chosen rows it says why, and has no button for it', async () => {
  await open('cash');
  await fireEvent(button(/^Rent office/), 'longPress');
  await press('Delete');
  expect(screen.getByText('Nothing to delete')).toBeTruthy();
  expect(screen.getByText('1 reconciled payment stays: open it to delete it.')).toBeTruthy();
  expect(screen.queryByRole('button', { name: /^Delete \d/ })).toBeNull();
  await press('Close');
  await press('Close selection');
  await fireEvent(button(/^Transfer.*Card/), 'longPress');
  await press('Category');
  expect(screen.getByText('Nothing to change')).toBeTruthy();
  expect(screen.queryByTestId('category-picker')).toBeNull();
});

test('while it works a line says so, and neither Back nor a tap changes anything; a failure leaves all as it was, and chosen', async () => {
  await open('cash');
  let paint = () => {};
  mockPainted = new Promise((r) => (paint = r));
  await fireEvent(button(/^Bakery/), 'longPress');
  await press('Delete');
  await press('Delete 1 payment');
  expect(await screen.findByText('Deleting 1 payment…')).toBeTruthy();
  expect(await live()).toContain(ids.bread); // the line is there first
  await back();
  expect(screen.getByText('1 selected')).toBeTruthy();
  expect(button('Close selection')).toBeDisabled();
  await fireEvent.press(box(/^Dairy/));
  expect(screen.getByText('1 selected')).toBeTruthy();
  db.$client.exec("create trigger broken before update on transactions begin select raise(abort, 'secret -1000'); end");
  await act(async () => paint());
  expect(await screen.findByText('Nothing was deleted. Please try again.')).toBeTruthy();
  expect(screen.getByText('1 selected')).toBeTruthy();
  expect(screen.queryByText(/secret/)).toBeNull();
  expect(screen.queryByTestId('undo-bar')).toBeNull();
  db.$client.exec('drop trigger broken');
  await press('Delete');
  await press('Delete 1 payment');
  expect(await screen.findByText('1 payment deleted')).toBeTruthy();
});

test('a new choice right after a deletion: the undo stands above the bar of actions', async () => {
  await open('cash');
  await fireEvent(button(/^Bakery/), 'longPress');
  await press('Delete');
  await press('Delete 1 payment');
  await screen.findByText('1 payment deleted');
  const bottom = () => StyleSheet.flatten(screen.getByTestId('undo-place').props.style).bottom as number;
  const free = bottom();
  await fireEvent(button(/^Dairy/), 'longPress');
  await fireEvent(bar()!, 'layout', { nativeEvent: { layout: { height: 70 } } });
  expect(bottom()).toBe(free + 70);
  await press('Close selection');
  expect(bottom()).toBe(free);
});
