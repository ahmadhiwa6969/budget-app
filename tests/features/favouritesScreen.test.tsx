// The Favourites screen and its editor, in the real app shell: More, Add and Back are part of what is tested.
import React from 'react';
import { act, fireEvent, renderRouter, screen, waitFor, within } from 'expo-router/testing-library';
import { testDeviceDb } from '../support/sessionFakes';

let mockDriver: any = null;
jest.mock('react-native-safe-area-context', () => {
  const lib = require('react-native-safe-area-context/jest/mock').default;
  return { ...lib, useSafeAreaInsets: () => ({ top: 0, bottom: 0, left: 0, right: 0 }) };
});
jest.mock('../../src/platform/supabase', () => ({ supabase: null, isSupabaseConfigured: false }));
jest.mock('../../src/data/deviceDb', () => ({
  get deviceDbDriver() {
    return mockDriver;
  },
}));
jest.mock('../../src/platform/widgets', () => ({ widgetsAvailable: false, clearAll: jest.fn(async () => {}) }));
jest.mock('../../src/platform/fx', () => ({ fetchLiveRates: jest.fn(async () => ({ USD: 1_310_000 })) }));
jest.mock('expo-local-authentication', () => ({
  SecurityLevel: { NONE: 0 },
  getEnrolledLevelAsync: jest.fn(async () => 0),
  authenticateAsync: jest.fn(async () => ({ success: true })),
}));

import type { Repository } from '../../src/data/repository';
import { createServices, type FavouriteInput, type Services } from '../../src/data/services';
import { createSqliteRepository } from '../../src/data/sqliteRepository';
import { type Favourite, parseFavourites } from '../../src/domain/favourites';
import type { Account, BudgetSetting, Category, Payee, Transaction } from '../../src/domain/types';
import { useDataReady, useRepo, useServices } from '../../src/features/data';

/** The app's own services and repository: a change made with them is one that arrives while a screen is open. */
const app: { s: Services; repo: Repository } = {} as never;
function Grab() {
  app.s = useServices();
  app.repo = useRepo();
  return null;
}
function Tap() {
  return useDataReady() ? <Grab /> : null;
}
const PlanRoute = require('../../app/(tabs)/plan').default;
const routes = () => ({
  _layout: require('../../app/_layout').default,
  index: require('../../app/index').default,
  add: require('../../app/add').default,
  'settings/favourites': require('../../app/settings/favourites').default,
  'favourite/[id]': require('../../app/favourite/[id]').default,
  '(tabs)/_layout': require('../../app/(tabs)/_layout').default,
  '(tabs)/plan': () => (
    <>
      <Tap />
      <PlanRoute />
    </>
  ),
  '(tabs)/accounts/_layout': require('../../app/(tabs)/accounts/_layout').default,
  '(tabs)/accounts/index': require('../../app/(tabs)/accounts/index').default,
  '(tabs)/reports': require('../../app/(tabs)/reports').default,
  '(tabs)/more': require('../../app/(tabs)/more').default,
});

type World = { s: Services; repo: Repository; cash: Account; bank: Account; usd: Account; cat: (name: string) => string };
let world: World;
const favourite = (f: Partial<FavouriteInput> & { name: string }) =>
  world.s.saveFavourite({ mode: 'expense', amount: null, accountId: world.cash.id, payeeId: null, categoryId: null, memo: null, ...f });

async function open(url: string | (() => string), seed: () => Promise<unknown> = async () => {}) {
  mockDriver = testDeviceDb({ 'budget.id': 'b1' }, async (db: any) => {
    const repo = createSqliteRepository(db, 'b1');
    const s = createServices(repo, () => 1000);
    await s.seedBudget('Home', ['Groceries', 'Fuel', 'Rent']);
    const account = (name: string, currency: 'IQD' | 'USD') => s.createAccount({ name, type: 'cash', currency, startingBalance: 0 });
    const [cash, bank, usd] = [await account('Cash', 'IQD'), await account('Bank', 'IQD'), await account('Dollars', 'USD')];
    const categories = await repo.list<Category>('categories');
    world = { s, repo, cash, bank, usd, cat: (name) => categories.find((c) => c.name === name || c.systemKey === name)!.id };
    await seed();
  });
  await renderRouter(routes(), { initialUrl: '/plan' });
  await screen.findByRole('button', { name: 'Add transaction' });
  await go(typeof url === 'string' ? url : url());
}
const go = (url: string) => act(async () => require('expo-router').router.push(url));
const stored = async (): Promise<Favourite[]> => parseFavourites(await app.repo.list<BudgetSetting>('budget_settings'));
const button = (name: string | RegExp) => screen.getByRole('button', { name });
const press = (name: string | RegExp) => fireEvent.press(button(name));
const type = async (...keys: string[]) => {
  for (const k of keys)
    await fireEvent.press(k === 'back' ? screen.getByLabelText('Delete digit') : within(screen.getByTestId('keypad')).getByText(k));
};
const amount = () => screen.getByTestId('amount');
const onList = () => screen.findByRole('header', { name: 'Favourites' });
const onEditor = () => screen.findByRole('header', { name: 'Favourite' });
const pickAccount = async (name: string) => {
  await press(/^Account, /);
  await fireEvent.press(within(await screen.findByTestId('account-picker')).getByText(name));
};
/** Opens the editor of the one favourite there is, from the list. */
async function openEditor(name: RegExp, seed: () => Promise<unknown>) {
  await open('/settings/favourites', seed);
  await onList();
  await press(name);
  await onEditor();
}
const EMPTY = 'No favourites yet. Turn on "Save as favourite" when you add a payment.';

describe('the list', () => {
  test('More opens it; without favourites it says how to make one', async () => {
    await open('/more');
    expect(await screen.findByText('Payments you add often')).toBeTruthy();
    await press(/Favourites/);
    await onList();
    expect(screen.getByText(EMPTY)).toBeTruthy();
    await press('Back');
    expect(screen.getByText('Payments you add often')).toBeTruthy();
  });

  test('shows them by mode, with what a tap fills in', async () => {
    await open('/settings/favourites', async () => {
      await favourite({ name: 'Taxi', amount: 3_000, categoryId: world.cat('Fuel') });
      await favourite({ name: 'App', amount: 1_250, accountId: world.usd.id });
      await favourite({ name: 'Shop', mode: 'income', categoryId: world.cat('rta') });
      await favourite({ name: 'Old', amount: 500, accountId: world.bank.id, categoryId: world.cat('Rent') });
      await world.s.closeAccount(world.bank.id);
      const rent = (await world.repo.get<Category>('categories', world.cat('Rent')))!;
      await world.repo.upsert<Category>('categories', { ...rent, hidden: true });
    });
    await onList();
    expect(screen.queryByText(EMPTY)).toBeNull();
    const text = (id: string) => within(screen.getByTestId(id));
    expect(text('favourites-expense').getByText('3,000 · Cash · Fuel')).toBeTruthy();
    expect(text('favourites-expense').getByText('$12.50 · Dollars')).toBeTruthy();
    expect(text('favourites-expense').getByText('500 · Choose an account · Choose a category')).toBeTruthy();
    expect(text('favourites-income').getByText('Asks for the amount · Cash · Ready to Assign')).toBeTruthy();
    expect(button('Taxi, 3,000')).toBeTruthy();
    expect(button('Shop')).toBeTruthy();
  });

  test('moves one up and down within its mode; the ends are disabled', async () => {
    await open('/settings/favourites', async () => {
      for (const name of ['A', 'B', 'C']) await favourite({ name });
      await favourite({ name: 'I', mode: 'income' });
    });
    await onList();
    for (const end of ['Move A up', 'Move C down', 'Move I up', 'Move I down']) expect(button(end)).toBeDisabled();
    const order = async () => (await stored()).filter((f) => f.mode === 'expense').map((f) => f.name);
    await press('Move C up');
    await waitFor(() => expect(button('Move B down')).toBeDisabled());
    expect(await order()).toEqual(['A', 'C', 'B']);
    await press('Move A down');
    await waitFor(() => expect(button('Move C up')).toBeDisabled());
    expect(await order()).toEqual(['C', 'A', 'B']);
  });
});

describe('the editor', () => {
  const taxi = () => favourite({ name: 'Taxi', amount: 3_000, categoryId: world.cat('Fuel'), memo: 'To work' });

  test('changes name, amount, account and category, and keeps the rest', async () => {
    let payeeId = '';
    await openEditor(/^Taxi, /, async () => {
      payeeId = (await world.repo.upsert<Payee>('payees', { name: 'Careem', defaultCategoryId: null })).id;
      await favourite({ name: 'Taxi', amount: 3_000, categoryId: world.cat('Fuel'), memo: 'To work', payeeId });
    });
    expect(amount()).toHaveTextContent('3,000');
    expect(screen.getByLabelText('Payee, Careem')).toBeTruthy();
    expect(screen.getByLabelText('Note, To work')).toBeTruthy();
    await fireEvent.changeText(screen.getByLabelText('Name'), 'Night taxi');
    await type('0');
    await pickAccount('Bank');
    expect(amount()).toHaveTextContent('30,000'); // the same currency
    await press(/^Category, Fuel/);
    const picker = within(await screen.findByTestId('category-picker'));
    await fireEvent.changeText(picker.getByLabelText('Search categories'), 'Rent');
    await fireEvent.press(picker.getByRole('button', { name: 'Rent' }));
    await press('Save changes');
    await onList();
    expect(await stored()).toMatchObject([
      { name: 'Night taxi', amount: 30_000, accountId: world.bank.id, categoryId: world.cat('Rent'), memo: 'To work', payeeId, mode: 'expense' },
    ]);
  });

  test('an empty amount means that it asks each time; a name is required', async () => {
    await openEditor(/^Taxi, /, taxi);
    expect(screen.queryByText(/^No amount: /)).toBeNull();
    await type('back', 'back', 'back', 'back');
    expect(screen.getByText('No amount: you enter it each time.')).toBeTruthy();
    await fireEvent.changeText(screen.getByLabelText('Name'), ' ');
    expect(button('Save changes')).toBeDisabled();
    await fireEvent.changeText(screen.getByLabelText('Name'), 'Taxi');
    await press('Save changes');
    await onList();
    expect(await stored()).toMatchObject([{ amount: null }]);
  });

  test('another currency clears the amount, on the screen and in what is saved', async () => {
    await openEditor(/^Taxi, /, taxi);
    await type('0'); // a typed one too
    await pickAccount('Dollars');
    expect(amount()).toHaveTextContent('0.00');
    expect(screen.getByTestId('currency')).toHaveTextContent('USD');
    await press('Save changes');
    await onList();
    expect(await stored()).toMatchObject([{ accountId: world.usd.id, amount: null }]);
  });

  test('an amount typed after the change is in the new currency', async () => {
    await openEditor(/^Taxi, /, taxi);
    await pickAccount('Dollars');
    await type('5');
    await press('Save changes');
    await onList();
    expect(await stored()).toMatchObject([{ accountId: world.usd.id, amount: 500 }]);
  });

  test('says what is missing, and saving something else does not replace it', async () => {
    let before!: Favourite;
    await openEditor(/^Old, /, async () => {
      before = await favourite({ name: 'Old', amount: 500, accountId: world.bank.id, categoryId: world.cat('Rent') });
      await world.s.closeAccount(world.bank.id);
      const rent = (await world.repo.get<Category>('categories', world.cat('Rent')))!;
      await world.repo.upsert<Category>('categories', { ...rent, hidden: true });
    });
    expect(button('Account, Choose an account')).toBeTruthy();
    expect(screen.getByText('Bank is closed')).toBeTruthy();
    expect(button('Category, Choose a category')).toBeTruthy();
    expect(screen.getByText('Rent is hidden')).toBeTruthy();
    expect(amount()).toHaveTextContent('500');
    await fireEvent.changeText(screen.getByLabelText('Name'), 'Older');
    await press('Save changes');
    await onList();
    expect(await stored()).toEqual([{ ...before, name: 'Older' }]);
  });

  test('a deleted account: no amount can be shown or typed until another one is chosen', async () => {
    let before!: Favourite;
    await openEditor(/^Old/, async () => {
      before = await favourite({ name: 'Old', amount: 500, accountId: world.bank.id, categoryId: world.cat('Rent') });
      await world.repo.softDelete('accounts', world.bank.id);
      await world.repo.softDelete('categories', world.cat('Rent'));
    });
    expect(screen.getByText('The account was deleted')).toBeTruthy();
    expect(screen.getByText('The category was deleted')).toBeTruthy();
    expect(screen.queryByTestId('amount')).toBeNull();
    expect(screen.queryByTestId('keypad')).toBeNull();
    await fireEvent.changeText(screen.getByLabelText('Name'), 'Older');
    await press('Save changes');
    await onList();
    expect(await stored()).toEqual([{ ...before, name: 'Older' }]);
    await press(/^Older/);
    await onEditor();
    await pickAccount('Cash');
    expect(amount()).toHaveTextContent('0');
    await press('Save changes');
    await onList();
    expect(await stored()).toMatchObject([{ accountId: world.cash.id, amount: null, categoryId: before.categoryId }]);
  });

  test('income: Ready to Assign is not missing, and is offered', async () => {
    await openEditor(/^Salary/, () => favourite({ name: 'Salary', mode: 'income', categoryId: world.cat('rta') }));
    await press('Category, Ready to Assign');
    expect(await screen.findByTestId('category-picker')).toBeTruthy();
  });

  test('deletes after a confirm', async () => {
    await openEditor(/^Taxi, /, taxi);
    await press('Delete favourite');
    await fireEvent.press(within(await screen.findByTestId('delete-favourite')).getByRole('button', { name: 'Cancel' }));
    expect(await stored()).toHaveLength(1);
    await press('Delete favourite');
    await fireEvent.press(within(await screen.findByTestId('delete-favourite')).getByRole('button', { name: 'Delete favourite' }));
    expect(await screen.findByText(EMPTY)).toBeTruthy();
    expect(await stored()).toEqual([]);
  });

  test('Save without a change writes nothing', async () => {
    await openEditor(/^Taxi, /, taxi);
    const update = jest.spyOn(app.s, 'updateFavourite');
    await press('Save changes');
    await onList();
    expect(update).not.toHaveBeenCalled();
  });
});

describe('a change from another device while the editor is open', () => {
  const open1 = (f: Partial<FavouriteInput> = {}) => openEditor(/^Taxi/, () => favourite({ name: 'Taxi', amount: 3_000, ...f }));
  const elsewhere = (work: () => Promise<unknown>) => act(async () => void (await work()));

  test('deleted: it says so, and does not come back', async () => {
    await open1();
    const [f] = await stored();
    await fireEvent.changeText(screen.getByLabelText('Name'), 'Mine');
    await elsewhere(() => app.s.deleteFavourite(f.id));
    expect(await screen.findByText('This favourite no longer exists.')).toBeTruthy();
    expect(screen.queryByRole('button', { name: 'Save changes' })).toBeNull();
    await press('Back');
    await onList();
    expect(await stored()).toEqual([]);
  });

  test('deleted just before Save: an error, and it does not come back', async () => {
    await open1();
    const [f] = await stored();
    await fireEvent.changeText(screen.getByLabelText('Name'), 'Mine');
    const real = app.s.updateFavourite;
    jest.spyOn(app.s, 'updateFavourite').mockImplementationOnce(async (id, patch) => {
      await app.s.deleteFavourite(f.id);
      return real(id, patch);
    });
    await press('Save changes');
    expect(await screen.findByText('This favourite no longer exists.')).toBeTruthy();
    expect(await stored()).toEqual([]);
  });

  test('changed: what was not touched here follows it, and is not written back', async () => {
    await open1();
    const [f] = await stored();
    await fireEvent.changeText(screen.getByLabelText('Name'), 'Mine');
    await elsewhere(() => app.s.updateFavourite(f.id, { amount: 4_000, categoryId: world.cat('Fuel'), name: 'Theirs' }));
    await waitFor(() => expect(amount()).toHaveTextContent('4,000'));
    expect(screen.getByLabelText('Name').props.value).toBe('Mine');
    await press('Save changes');
    await onList();
    expect(await stored()).toMatchObject([{ name: 'Mine', amount: 4_000, categoryId: world.cat('Fuel') }]);
  });

  test('moved to another currency: digits typed for the old one are not saved in the new one', async () => {
    await open1();
    const [f] = await stored();
    await type('0');
    await elsewhere(() => app.s.updateFavourite(f.id, { accountId: world.usd.id, amount: 1_250 }));
    await waitFor(() => expect(amount()).toHaveTextContent('12.50'));
    await press('Save changes');
    await onList();
    expect(await stored()).toMatchObject([{ accountId: world.usd.id, amount: 1_250 }]);
  });
});

describe('Edit in the Add form', () => {
  test('is the last chip; coming back keeps what was typed, and shows the changed favourites', async () => {
    await open('/add', () => favourite({ name: 'Taxi', amount: 3_000 }));
    await screen.findByTestId('amount');
    await type('7', '000');
    await fireEvent.changeText(screen.getByLabelText('Payee'), 'Careem');
    await fireEvent.changeText(screen.getByLabelText('Name / note'), 'Late');
    await fireEvent.press(screen.getByRole('button', { name: 'Yesterday' }));
    const chips = within(screen.getByTestId('favourites')).getAllByRole('button');
    expect(chips.map((c) => c.props.accessibilityLabel)).toEqual(['Taxi, 3,000', 'Edit favourites']);
    expect(chips[1]).toHaveTextContent('Edit');
    await fireEvent.press(chips[1]);
    await onList();
    await press('Taxi, 3,000');
    await onEditor();
    await fireEvent.changeText(screen.getByLabelText('Name'), 'Cab');
    await press('Save changes');
    await onList();
    await press('Back');
    expect(await screen.findByRole('button', { name: 'Cab, 3,000' })).toBeTruthy();
    expect(amount()).toHaveTextContent('7,000');
    expect(screen.getByLabelText('Payee').props.value).toBe('Careem');
    expect(screen.getByLabelText('Name / note').props.value).toBe('Late');
    expect(screen.getByRole('button', { name: 'Yesterday', selected: true })).toBeTruthy();
  });

  test('a payment whose save ends while Edit is open closes Add on the way back, and is saved once', async () => {
    await open('/add', () => favourite({ name: 'Taxi', amount: 3_000 }));
    await press('Taxi, 3,000');
    const add = app.s.addTransaction.bind(app.s);
    let finish = () => {};
    const held = new Promise<void>((resolve) => (finish = resolve));
    const spy = jest.spyOn(app.s, 'addTransaction').mockImplementation(async (input) => {
      await held;
      return add(input);
    });
    const save = button('Save expense');
    // Not awaited to its end: act would wait for the save itself.
    await act(async () => void save.props.onClick({ stopPropagation() {}, nativeEvent: {} }));
    expect(spy).toHaveBeenCalledTimes(1);
    await go('/settings/favourites');
    await onList();
    await act(async () => finish());
    await waitFor(async () => expect((await app.repo.list<Transaction>('transactions')).filter((t) => t.amount === -3_000)).toHaveLength(1));
    // The list is still what is shown: the save closed nothing that is not its own.
    await onList();
    expect(screen).toHavePathname('/settings/favourites');
    await press('Back');
    await waitFor(() => expect(screen).toHavePathname('/plan'));
    expect(spy).toHaveBeenCalledTimes(1);
  });

  test('two quick taps open one screen', async () => {
    await open('/add', () => favourite({ name: 'Taxi', amount: 3_000 }));
    const edit = await screen.findByRole('button', { name: 'Edit favourites' });
    await act(async () => {
      edit.props.onClick?.({ stopPropagation() {}, nativeEvent: {} });
      edit.props.onClick?.({ stopPropagation() {}, nativeEvent: {} });
    });
    await onList();
    await press('Back');
    await waitFor(() => expect(screen).toHavePathname('/add'));
  });

  test('is not there without favourites', async () => {
    await open('/add');
    await screen.findByTestId('amount');
    expect(screen.queryByRole('button', { name: 'Edit favourites' })).toBeNull();
  });
});

test('the widget\'s + while a payment is being edited opens an empty form, not a copy of that payment', async () => {
  let id = '';
  await open(
    () => `/add?id=${id}`,
    async () => {
      const row = await world.s.addTransaction({ accountId: world.cash.id, date: '2026-12-01', amount: -9_000, payeeName: 'Rent office' });
      id = row.id;
    },
  );
  await screen.findByRole('header', { name: 'Edit transaction' });
  expect(amount()).toHaveTextContent('9,000');
  await act(async () => require('expo-router').router.setParams({ id: undefined }));
  await screen.findByRole('header', { name: 'Add' });
  expect(amount()).toHaveTextContent('0');
  expect(screen.getByLabelText('Payee').props.value).toBe('');
});
