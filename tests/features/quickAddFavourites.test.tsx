import React from 'react';
import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react-native';
import AddRoute from '../../app/add';
import type { Repository } from '../../src/data/repository';
import { today } from '../../src/data/serviceUtils';
import type { FavouriteInput, Services } from '../../src/data/services';
import { type Favourite, FAVOURITE_LIMIT, FAVOURITE_LIMIT_REACHED, parseFavourites } from '../../src/domain/favourites';
import type { Account, BudgetSetting, Category, Payee, ScheduledTransaction, Transaction } from '../../src/domain/types';
import { DataProvider, useDataReady, useRepo, useServices } from '../../src/features/data';
import { SessionProvider } from '../../src/features/session';
import { testDeviceDb } from '../support/sessionFakes';

// No live rates in tests: only manual rates count.
jest.mock('../../src/platform/fx', () => ({ fetchLiveRates: jest.fn(async () => ({})) }));

let mockParams: Record<string, string | undefined> = {};
const mockBack = jest.fn();
jest.mock('expo-router', () => ({
  ...jest.requireActual('expo-router'),
  useRouter: () => ({ back: mockBack, replace: jest.fn(), push: jest.fn(), canGoBack: () => true }),
  useLocalSearchParams: () => mockParams,
}));

type Out = { services?: Services; repo?: Repository };
function Probe({ out, children }: { out: Out; children: () => React.ReactNode }) {
  return useDataReady() ? <Inner out={out}>{children}</Inner> : null;
}
function Inner({ out, children }: { out: Out; children: () => React.ReactNode }) {
  out.services = useServices();
  out.repo = useRepo();
  return <>{children()}</>;
}

/** What every test starts with: Cash (the default account) and Bank in IQD, Dollars in USD. */
type World = { s: Services; repo: Repository; cash: Account; bank: Account; usd: Account; cat: (name: string) => string; payee: (name: string) => Promise<string> };

/** The Add screen on a real SQLite repository; `seed` returns the route params. */
async function mount(seed: (w: World) => Promise<Record<string, string> | void> = async () => {}): Promise<World> {
  const out: Out = {};
  let ready = false;
  const tree = () => (
    <SessionProvider client={null} deviceDb={testDeviceDb({ 'budget.id': 'b1' })}>
      <DataProvider>
        <Probe out={out}>{() => (ready ? <AddRoute /> : null)}</Probe>
      </DataProvider>
    </SessionProvider>
  );
  const r = await render(tree());
  await waitFor(() => expect(out.services).toBeDefined());
  const { services: s, repo } = out as Required<Out>;
  let world!: World;
  await act(async () => {
    await s.seedBudget('Home', ['Groceries', 'Fuel', 'Rent']);
    await s.setManualRate('USD', 1_500_000);
    const account = (name: string, currency: 'IQD' | 'USD') => s.createAccount({ name, type: 'cash', currency, startingBalance: 0 });
    const cash = await account('Cash', 'IQD');
    const bank = await account('Bank', 'IQD');
    const usd = await account('Dollars', 'USD');
    const categories = await repo.list<Category>('categories');
    world = {
      s,
      repo,
      cash,
      bank,
      usd,
      cat: (name) => categories.find((c) => c.name === name || c.systemKey === name)!.id,
      payee: async (name) => (await repo.upsert<Payee>('payees', { name, defaultCategoryId: null })).id,
    };
    mockParams = (await seed(world)) ?? {};
    await repo.list('rates');
  });
  ready = true;
  await r.rerender(tree());
  await screen.findByTestId('quick-add');
  await screen.findByTestId('amount');
  return world;
}

const favourite = (w: World, f: Partial<FavouriteInput> & { name: string }) =>
  w.s.saveFavourite({ mode: 'expense', amount: null, accountId: w.cash.id, payeeId: null, categoryId: null, memo: null, ...f });
const payments = async (repo: Repository) =>
  (await repo.list<Transaction>('transactions')).filter((t) => t.kind !== 'adjustment' && t.kind !== 'revaluation');
const stored = async (repo: Repository): Promise<Favourite[]> => parseFavourites(await repo.list<BudgetSetting>('budget_settings'));

const button = (name: string | RegExp) => screen.getByRole('button', { name });
const press = (name: string | RegExp) => fireEvent.press(button(name));
const tab = (name: string) => fireEvent.press(screen.getByRole('tab', { name }));
const chip = (name: string) => fireEvent.press(within(screen.getByTestId('favourites')).getByRole('button', { name }));
/** Without Edit, the last one. */
const chips = () => within(screen.getByTestId('favourites')).getAllByRole('button').slice(0, -1);
const type = async (...keys: string[]) => {
  for (const k of keys) await fireEvent.press(within(screen.getByTestId('keypad')).getByText(k));
};
const amount = () => screen.getByTestId('amount');
const value = (label: string) => screen.getByLabelText(label).props.value;
const turn = (label: string, on: boolean) => fireEvent(screen.getByLabelText(label), 'valueChange', on);
const closed = () => waitFor(() => expect(mockBack).toHaveBeenCalled());
const pickCategory = async (name: string) => {
  await press(/^Category, /);
  const picker = within(await screen.findByTestId('category-picker'));
  await fireEvent.changeText(picker.getByLabelText('Search categories'), name);
  await fireEvent.press(picker.getByRole('button', { name }));
};
const touch = { stopPropagation: () => {}, persist: () => {}, nativeEvent: {} };
/** A tap on Save that doesn't wait for the save. */
const tapSave = async () => {
  const { onClick } = button('Save expense').props;
  await act(async () => void onClick(touch));
};
/** The next call of a service waits until it may go on, or fails. */
const hold = (s: Services, name: 'addTransaction' | 'saveFavourite') => {
  const real = s[name] as (...args: unknown[]) => Promise<unknown>;
  let goOn = () => {};
  let fail = (_: Error) => {};
  const gate = new Promise<void>((resolve, reject) => {
    goOn = resolve;
    fail = reject;
  });
  jest.spyOn(s, name).mockImplementationOnce((async (...args: unknown[]) => {
    await gate;
    return real(...args);
  }) as never);
  return { goOn: () => goOn(), fail: (e: Error) => fail(e) };
};
const PAID = 'The payment is saved. Only the favourite is left to save.';
const FAILED = "Saved, but the favourite couldn't be saved. Try again.";

beforeEach(() => jest.clearAllMocks());

describe('the row of favourites', () => {
  test('is not there without favourites of the mode', async () => {
    await mount(async (w) => void (await favourite(w, { name: 'Salary', mode: 'income' })));
    expect(screen.queryByTestId('favourites')).toBeNull();
    await tab('Income');
    expect(chips()).toHaveLength(1);
  });

  test('shows those of the mode in their order, with the amount', async () => {
    await mount(async (w) => {
      await favourite(w, { name: 'Taxi', amount: 3_000 });
      await favourite(w, { name: 'Bread' });
      await favourite(w, { name: 'App', amount: 1_250, accountId: w.usd.id });
      await favourite(w, { name: 'Shop', mode: 'income', amount: 50_000 });
    });
    expect(chips().map((c) => c.props.accessibilityLabel)).toEqual(['Taxi, 3,000', 'Bread', 'App, $12.50']);
    expect(chips()[0]).toHaveTextContent('Taxi · 3,000');
    expect(chips()[1]).toHaveTextContent('Bread');
    expect(chips()[2]).toHaveTextContent('App · $12.50');
    await tab('Income');
    expect(chips().map((c) => c.props.accessibilityLabel)).toEqual(['Shop, 50,000']);
    await tab('Transfer');
    expect(screen.queryByTestId('favourites')).toBeNull();
  });

  test('is not there when the settings table cannot be read: the form works without', async () => {
    const w = await mount(async (w) => {
      await favourite(w, { name: 'Taxi', amount: 3_000 });
      const { list } = w.repo;
      jest.spyOn(w.repo, 'list').mockImplementation(((table: never, where: never) =>
        table === 'budget_settings' ? Promise.reject(new Error('no such table')) : list.call(w.repo, table, where)) as never);
    });
    expect(screen.queryByTestId('favourites')).toBeNull();
    await type('5');
    await press('Save expense');
    await closed();
    expect(await payments(w.repo)).toHaveLength(1);
  });

  test('is not there when editing', async () => {
    await mount(async (w) => {
      await favourite(w, { name: 'Taxi', amount: 3_000 });
      return { id: (await w.s.addTransaction({ accountId: w.cash.id, date: today(), amount: -7_000 })).id };
    });
    expect(amount()).toHaveTextContent('7,000');
    expect(screen.queryByTestId('favourites')).toBeNull();
  });
});

describe('tapping a favourite', () => {
  test('fills the form, and Save adds the payment: two taps', async () => {
    const w = await mount(async (w) => {
      await favourite(w, {
        name: 'Taxi',
        amount: 3_000,
        accountId: w.bank.id,
        payeeId: await w.payee('Careem'),
        categoryId: w.cat('Rent'),
        memo: 'To work',
      });
    });
    await chip('Taxi, 3,000');
    expect(await payments(w.repo)).toHaveLength(0); // it never saves by itself
    expect(amount()).toHaveTextContent('3,000');
    expect(value('Payee')).toBe('Careem');
    expect(value('Name / note')).toBe('To work');
    expect(button(/^Category, Rent/)).toBeTruthy();
    expect(button('From, Bank')).toBeTruthy();
    await press('Save expense');
    await closed();
    const rows = await payments(w.repo);
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({ amount: -3_000, accountId: w.bank.id, categoryId: w.cat('Rent'), name: 'To work', date: today() });
    expect(await w.repo.get<Payee>('payees', rows[0].payeeId!)).toMatchObject({ name: 'Careem' });
    expect(await stored(w.repo)).toHaveLength(1);
  });

  test('another one replaces the first completely', async () => {
    await mount(async (w) => {
      await favourite(w, { name: 'Taxi', amount: 3_000, accountId: w.bank.id, payeeId: await w.payee('Careem'), categoryId: w.cat('Fuel'), memo: 'To work' });
      await favourite(w, { name: 'Bread', amount: 500, categoryId: w.cat('Groceries') });
      await favourite(w, { name: 'Plain' });
    });
    await chip('Taxi, 3,000');
    await chip('Bread, 500');
    expect(amount()).toHaveTextContent('500');
    expect(value('Payee')).toBe('');
    expect(value('Name / note')).toBe('');
    expect(button(/^Category, Groceries/)).toBeTruthy();
    expect(button('From, Cash')).toBeTruthy();
    await chip('Plain');
    expect(button('Category, None')).toBeTruthy();
  });

  test('without an amount: a typed one stays, one from an earlier favourite is cleared', async () => {
    await mount(async (w) => {
      await favourite(w, { name: 'Taxi', amount: 3_000 });
      await favourite(w, { name: 'Bread' });
    });
    await type('7', '000');
    await chip('Bread');
    expect(amount()).toHaveTextContent('7,000');
    await chip('Taxi, 3,000');
    await chip('Bread');
    expect(amount()).toHaveTextContent('0');
    expect(button('Save expense')).toBeDisabled();
    // Changed by hand after the favourite: typed.
    await chip('Taxi, 3,000');
    await type('5');
    await chip('Bread');
    expect(amount()).toHaveTextContent('30,005');
  });

  test('an amount of a favourite is cleared when the currency changes, by a tab or by hand (review, probe D)', async () => {
    await mount(async (w) => {
      await favourite(w, { name: 'Taxi', amount: 3_000 });
      await favourite(w, { name: 'App', amount: 1_250, accountId: w.usd.id });
    });
    const pickAccount = async (name: string) => {
      await press(/^From, /);
      await fireEvent.press(within(await screen.findByTestId('account-picker')).getByText(name));
    };
    await chip('App, $12.50');
    await tab('Transfer');
    await tab('Expense');
    expect(button('From, Cash')).toBeTruthy();
    expect(amount()).toHaveTextContent('0');
    await chip('Taxi, 3,000');
    await pickAccount('Bank');
    expect(amount()).toHaveTextContent('3,000');
    await pickAccount('Dollars');
    expect(amount()).toHaveTextContent('0.00');
    // Cleared, not hidden.
    await pickAccount('Cash');
    expect(amount()).toHaveTextContent('0');
    // A typed amount stays when the account is changed by hand.
    await type('7');
    await pickAccount('Dollars');
    expect(amount()).toHaveTextContent('7.00');
  });

  test('a typed amount is cleared by a favourite without one in another currency only', async () => {
    await mount(async (w) => {
      await favourite(w, { name: 'Lunch', accountId: w.bank.id });
      await favourite(w, { name: 'App', accountId: w.usd.id });
    });
    await type('7', '000');
    await chip('Lunch');
    expect(amount()).toHaveTextContent('7,000');
    await chip('App');
    expect(amount()).toHaveTextContent('0.00');
  });

  test("an earlier favourite's amount is known as such after a look at another tab", async () => {
    await mount(async (w) => {
      await favourite(w, { name: 'Taxi', amount: 3_000 });
      await favourite(w, { name: 'Bread' });
    });
    await chip('Taxi, 3,000');
    await tab('Transfer');
    await tab('Expense');
    expect(amount()).toHaveTextContent('3,000');
    await chip('Bread');
    expect(amount()).toHaveTextContent('0');
  });

  test('the date and Repeat stay', async () => {
    await mount(async (w) => void (await favourite(w, { name: 'Taxi', amount: 3_000 })));
    await press('Yesterday');
    await press('Repeat, Never');
    await press('Every month');
    await chip('Taxi, 3,000');
    expect(screen.getByRole('button', { name: 'Yesterday', selected: true })).toBeTruthy();
    expect(button(/^Repeat, Every month/)).toBeTruthy();
  });

  test("its category is the owner's choice: a payee does not replace it", async () => {
    await mount(async (w) => {
      await w.repo.upsert<Payee>('payees', { name: 'Shell', defaultCategoryId: w.cat('Fuel') });
      await favourite(w, { name: 'Shop', amount: 500, categoryId: w.cat('Groceries') });
      await favourite(w, { name: 'Any', amount: 700 });
    });
    await chip('Shop, 500');
    await fireEvent.changeText(screen.getByLabelText('Payee'), 'Shell');
    expect(button(/^Category, Groceries/)).toBeTruthy();
    // One without a category chose none.
    await chip('Any, 700');
    await fireEvent.changeText(screen.getByLabelText('Payee'), 'Shell');
    expect(button(/^Category, Fuel/)).toBeTruthy();
  });

  test('what went away is left out', async () => {
    await mount(async (w) => {
      const gone = await w.payee('Gone');
      await favourite(w, { name: 'Dinner', amount: 1_250, accountId: w.usd.id, categoryId: w.cat('Fuel'), payeeId: gone, memo: 'Friday' });
      await favourite(w, { name: 'Lunch', amount: 9_000, accountId: w.bank.id, categoryId: w.cat('Groceries') });
      await w.s.closeAccount(w.usd.id);
      await w.s.closeAccount(w.bank.id);
      await w.repo.softDelete('payees', gone);
      const fuel = (await w.repo.get<Category>('categories', w.cat('Fuel')))!;
      await w.repo.upsert<Category>('categories', { ...fuel, hidden: true });
    });
    await chip('Dinner, $12.50');
    expect(button('From, Cash')).toBeTruthy();
    expect(amount()).toHaveTextContent('0'); // dollars are not dinars
    expect(value('Payee')).toBe('');
    expect(value('Name / note')).toBe('Friday');
    expect(button('Category, None')).toBeTruthy();
    await chip('Lunch, 9,000');
    expect(button('From, Cash')).toBeTruthy();
    expect(amount()).toHaveTextContent('9,000');
  });

  test('the account it falls back to is the default one, not the one picked last', async () => {
    await mount(async (w) => {
      await favourite(w, { name: 'Taxi', amount: 1_000, accountId: w.usd.id });
      await favourite(w, { name: 'Lunch', amount: 9_000, accountId: w.bank.id });
      await w.s.closeAccount(w.bank.id);
    });
    await chip('Taxi, $10.00');
    expect(button('From, Dollars')).toBeTruthy();
    await chip('Lunch, 9,000');
    expect(button('From, Cash')).toBeTruthy();
    expect(amount()).toHaveTextContent('9,000');
  });

  test('a rate typed for another currency is dropped', async () => {
    await mount(async (w) => {
      await favourite(w, { name: 'Taxi', amount: 3_000 });
      await favourite(w, { name: 'App', amount: 1_250, accountId: w.usd.id });
    });
    await chip('App, $12.50');
    await press(/^Rate, /);
    await fireEvent.changeText(screen.getByLabelText('Rate'), '1,400');
    await chip('App, $12.50');
    expect(value('Rate')).toBe('1,400');
    await chip('Taxi, 3,000');
    await chip('App, $12.50');
    expect(button('Rate, 1 USD = 1,500 IQD')).toBeTruthy();
  });

  test('takes the place of a split', async () => {
    const w = await mount(async (w) => void (await favourite(w, { name: 'Taxi', amount: 3_000, categoryId: w.cat('Rent') })));
    await type('5', '000');
    await press('Split');
    await fireEvent.press(await screen.findByLabelText('Close sheet'));
    expect(button(/^Category, Split/)).toBeTruthy();
    await chip('Taxi, 3,000');
    expect(button(/^Category, Rent/)).toBeTruthy();
    await press('Save expense');
    await closed();
    expect((await payments(w.repo)).map((t) => [t.kind, t.amount])).toEqual([['normal', -3_000]]);
  });

  test('income: Ready to Assign, a positive amount', async () => {
    const w = await mount(async (w) => {
      await favourite(w, { name: 'Salary', mode: 'income', amount: 900_000, categoryId: w.cat('rta'), accountId: w.bank.id });
      return { mode: 'income' };
    });
    await chip('Salary, 900,000');
    expect(button(/^Category, Ready to Assign/)).toBeTruthy();
    await press('Save income');
    await closed();
    expect((await payments(w.repo))[0]).toMatchObject({ amount: 900_000, accountId: w.bank.id, categoryId: w.cat('rta') });
  });

  test('two taps on the chip and on Save write one payment, also when the screen is slow to close', async () => {
    const w = await mount(async (w) => void (await favourite(w, { name: 'Taxi', amount: 3_000 })));
    await chip('Taxi, 3,000');
    await chip('Taxi, 3,000');
    const { onClick } = button('Save expense').props;
    await act(async () => {
      onClick(touch);
      onClick(touch); // before the first tap has rendered
    });
    await closed();
    await press('Save expense'); // still on the screen
    expect(await payments(w.repo)).toHaveLength(1);
    expect(mockBack).toHaveBeenCalledTimes(1);
  });
});

describe('Save as favourite', () => {
  test('is off at first: a payment alone makes no favourite', async () => {
    const w = await mount();
    expect(screen.getByLabelText('Save as favourite').props.value).toBe(false);
    expect(screen.queryByLabelText('Name')).toBeNull();
    await type('5');
    await press('Save expense');
    await closed();
    expect(await stored(w.repo)).toEqual([]);
  });

  test('stores the payment, with the row of a payee it just made', async () => {
    const w = await mount();
    await type('3', '000');
    await fireEvent.changeText(screen.getByLabelText('Payee'), ' Careem ');
    await fireEvent.changeText(screen.getByLabelText('Name / note'), 'To work');
    await pickCategory('Rent');
    await turn('Save as favourite', true);
    expect(value('Name')).toBe('Careem');
    expect(screen.getByLabelText('Remember the amount').props.value).toBe(true);
    await fireEvent.changeText(screen.getByLabelText('Name'), 'Taxi');
    await press('Save expense');
    await closed();
    const [payee] = await w.repo.list<Payee>('payees');
    expect(await payments(w.repo)).toHaveLength(1);
    expect(await stored(w.repo)).toMatchObject([
      { name: 'Taxi', mode: 'expense', amount: 3_000, accountId: w.cash.id, payeeId: payee.id, categoryId: w.cat('Rent'), memo: 'To work' },
    ]);
  });

  test('without the amount, for an income', async () => {
    const w = await mount(async () => ({ mode: 'income' }));
    await type('9', '000');
    await turn('Save as favourite', true);
    expect(value('Name')).toBe('Ready to Assign');
    await turn('Remember the amount', false);
    await press('Save income');
    await closed();
    expect(await stored(w.repo)).toMatchObject([
      { name: 'Ready to Assign', mode: 'income', amount: null, payeeId: null, categoryId: w.cat('rta'), memo: null },
    ]);
  });

  test('the name follows the payee, else the category, until it is typed; it is required', async () => {
    await mount();
    await type('5');
    await turn('Save as favourite', true);
    expect(value('Name')).toBe('');
    expect(button('Save expense')).toBeDisabled();
    await pickCategory('Fuel');
    expect(value('Name')).toBe('Fuel');
    expect(button('Save expense')).toBeEnabled();
    await fireEvent.changeText(screen.getByLabelText('Payee'), 'Shell');
    expect(value('Name')).toBe('Shell');
    await fireEvent.changeText(screen.getByLabelText('Name'), '  ');
    await fireEvent.changeText(screen.getByLabelText('Payee'), 'Total');
    expect(value('Name')).toBe('  ');
    expect(button('Save expense')).toBeDisabled();
    await turn('Save as favourite', false);
    expect(button('Save expense')).toBeEnabled();
  });

  test('is not offered with Repeat or a split, and what was turned on before is not saved', async () => {
    const w = await mount();
    await type('5', '000');
    await fireEvent.changeText(screen.getByLabelText('Payee'), 'Shell');
    await turn('Save as favourite', true);
    await press('Split');
    await fireEvent.press(await screen.findByLabelText('Close sheet'));
    expect(screen.queryByLabelText('Save as favourite')).toBeNull();
    await press(/^Category, Split/);
    await press("Don't split");
    expect(screen.getByLabelText('Save as favourite')).toBeTruthy();
    await press('Repeat, Never');
    await press('Every month');
    expect(screen.queryByLabelText('Save as favourite')).toBeNull();
    expect(screen.queryByLabelText('Remember the amount')).toBeNull();
    await press('Save expense');
    await closed();
    expect(await w.repo.list<ScheduledTransaction>('scheduled_transactions')).toHaveLength(1);
    expect(await stored(w.repo)).toEqual([]);
  });

  test('from an edited payment', async () => {
    let id = '';
    const w = await mount(async (w) => {
      id = (await w.s.addTransaction({ accountId: w.usd.id, date: today(), amount: -1_250, payeeName: 'App store', categoryId: w.cat('Fuel') })).id;
      return { id };
    });
    await turn('Save as favourite', true);
    expect(value('Name')).toBe('App store');
    await type('5'); // no third decimal: unchanged
    await press('Save changes');
    await closed();
    const rows = await payments(w.repo);
    expect(rows).toHaveLength(1);
    expect(await stored(w.repo)).toMatchObject([
      { name: 'App store', mode: 'expense', amount: -rows[0].amount, accountId: w.usd.id, payeeId: rows[0].payeeId, categoryId: w.cat('Fuel') },
    ]);
  });

  test("is not offered for a split or a schedule's row", async () => {
    await mount(async (w) => {
      const t = await w.s.addTransaction({
        accountId: w.cash.id,
        date: today(),
        amount: -5_000,
        splits: [
          { categoryId: w.cat('Fuel'), amount: -2_000 },
          { categoryId: w.cat('Groceries'), amount: -3_000 },
        ],
      });
      return { id: t.id };
    });
    expect(amount()).toHaveTextContent('5,000');
    expect(screen.queryByLabelText('Save as favourite')).toBeNull();
    await screen.unmount();
    await mount(async (w) => {
      await w.s.createSchedule({
        accountId: w.cash.id,
        categoryId: null,
        payeeName: 'Landlord',
        name: null,
        amount: -5_000,
        rule: { freq: 'month', every: 1 },
        startDate: today(),
        remind: false,
      });
      return { id: (await payments(w.repo))[0].id };
    });
    expect(button('Schedule, Edit schedule')).toBeTruthy();
    expect(screen.queryByLabelText('Save as favourite')).toBeNull();
  });

  test('at the limit, both modes together, it says so instead', async () => {
    await mount(async (w) => {
      for (let i = 0; i < FAVOURITE_LIMIT; i++) await favourite(w, { name: `F${i}`, mode: i % 2 ? 'income' : 'expense' });
    });
    expect(screen.getByText(FAVOURITE_LIMIT_REACHED)).toBeTruthy();
    expect(screen.queryByLabelText('Save as favourite')).toBeNull();
    await type('5');
    await press('Save expense');
    await closed();
  });

  test('a limit reached meanwhile (another device): the payment is saved without one', async () => {
    const w = await mount();
    const save = jest.spyOn(w.s, 'saveFavourite');
    await type('5');
    await turn('Save as favourite', true);
    await act(async () => {
      for (let i = 0; i < FAVOURITE_LIMIT; i++) await favourite(w, { name: `F${i}` });
    });
    await screen.findByText(FAVOURITE_LIMIT_REACHED);
    await press('Save expense');
    await closed();
    expect(await payments(w.repo)).toHaveLength(1);
    expect(save).toHaveBeenCalledTimes(FAVOURITE_LIMIT);
  });
});

describe('a favourite that could not be saved', () => {
  /** Everything on the screen that could still change the payment. */
  const expectLocked = () => {
    expect(screen.getByText(PAID)).toBeTruthy();
    for (const id of ['keypad', 'favourites', 'suggested', 'payee-suggestions']) expect(screen.queryByTestId(id)).toBeNull();
    for (const label of ['Payee', 'Name / note', 'Rate']) expect(screen.queryByLabelText(label)).toBeNull();
    const names = screen.getAllByRole('button').map((b) => b.props.accessibilityLabel);
    expect(names.filter((n) => /^(Category|From|To|Rate|Repeat|Today|Yesterday|Pick a date|Split)/.test(n))).toEqual([]);
    expect(screen.getAllByRole('tab')).toHaveLength(1);
  };

  test('the payment can only be read while its favourite waits; the retry saves the favourite', async () => {
    const w = await mount(async (w) => void (await favourite(w, { name: 'Bread', amount: 500 })));
    const save = jest.spyOn(w.s, 'saveFavourite').mockRejectedValueOnce(new Error('disk full'));
    await type('3', '000');
    await fireEvent.changeText(screen.getByLabelText('Payee'), 'Careem');
    await turn('Save as favourite', true);
    await press('Save expense');
    expect(await screen.findByText(FAILED)).toBeTruthy();
    const before = await payments(w.repo);
    expect(before).toHaveLength(1);
    expect(mockBack).not.toHaveBeenCalled();

    expectLocked();
    expect(screen.getByLabelText('Amount, 3,000')).toBeTruthy();
    expect(screen.getByLabelText('Payee, Careem')).toBeTruthy();
    expect(screen.getByLabelText('From, Cash')).toBeTruthy();
    await fireEvent.changeText(screen.getByLabelText('Name'), 'Taxi');
    await turn('Remember the amount', false);
    await turn('Remember the amount', true);
    await press('Save favourite');
    await closed();
    expect(await payments(w.repo)).toEqual(before);
    expect(save).toHaveBeenCalledTimes(2);
    expect((await stored(w.repo)).find((f) => f.name === 'Taxi')).toMatchObject({ amount: 3_000, payeeId: before[0].payeeId });
    expect((await w.repo.list<Payee>('payees')).map((p) => p.name)).toEqual(['Careem']);
  });

  test('can be given up: turned off, the button only closes', async () => {
    const w = await mount();
    jest.spyOn(w.s, 'saveFavourite').mockRejectedValue(new Error('disk full'));
    await type('3', '000');
    await fireEvent.changeText(screen.getByLabelText('Payee'), 'Careem');
    await turn('Save as favourite', true);
    await press('Save expense');
    await screen.findByText(FAILED);
    await turn('Save as favourite', false);
    await press('Done');
    await closed();
    expect(await payments(w.repo)).toHaveLength(1);
    expect(await w.repo.list('scheduled_transactions')).toEqual([]);
    expect(await stored(w.repo)).toEqual([]);
  });

  test('the same for an edited payment: it is changed once', async () => {
    let id = '';
    const w = await mount(async (w) => {
      id = (await w.s.addTransaction({ accountId: w.cash.id, date: today(), amount: -7_000, payeeName: 'Shell' })).id;
      return { id };
    });
    jest.spyOn(w.s, 'saveFavourite').mockRejectedValueOnce(new Error('disk full'));
    const update = jest.spyOn(w.s, 'updateTransaction');
    await turn('Save as favourite', true);
    await type('0');
    await press('Save changes');
    await screen.findByText(FAILED);
    expectLocked();
    await press('Save favourite');
    await closed();
    expect(update).toHaveBeenCalledTimes(1);
    expect((await payments(w.repo)).map((t) => t.amount)).toEqual([-70_000]);
    expect(await stored(w.repo)).toMatchObject([{ name: 'Shell', amount: 70_000 }]);
  });

  test('a foreign payment shows its rate, and its date and note', async () => {
    const w = await mount(async (w) => ({ accountId: w.usd.id }));
    jest.spyOn(w.s, 'saveFavourite').mockRejectedValueOnce(new Error('disk full'));
    await type('5');
    await press(/^Rate, /);
    await fireEvent.changeText(screen.getByLabelText('Rate'), '1,400');
    await fireEvent.changeText(screen.getByLabelText('Name / note'), 'Lunch');
    await press('Yesterday');
    await pickCategory('Fuel');
    await turn('Save as favourite', true);
    await press('Save expense');
    await screen.findByText(FAILED);
    expectLocked();
    for (const row of ['Amount, $5.00', 'Rate, 1 USD = 1,400 IQD', 'Note, Lunch', 'Category, Fuel', 'From, Dollars'])
      expect(screen.getByLabelText(row)).toBeTruthy();
    expect(screen.getByLabelText(/^Date, Yesterday/)).toBeTruthy();
  });

  test('tabs and fields are locked while it saves; then Done only closes (review, probe A)', async () => {
    const w = await mount();
    const answer = hold(w.s, 'saveFavourite');
    await type('3', '000');
    await fireEvent.changeText(screen.getByLabelText('Payee'), 'Careem');
    await turn('Save as favourite', true);
    await tapSave();
    await waitFor(() => expect(w.s.saveFavourite).toHaveBeenCalled());
    await tab('Transfer');
    await tab('Expense');
    await type('9');
    await fireEvent.changeText(screen.getByLabelText('Payee'), 'Other');
    await fireEvent.changeText(screen.getByLabelText('Name / note'), 'Other');
    expect([amount().props.children, value('Payee'), value('Name / note')]).toEqual(['3,000', 'Careem', '']);
    await act(async () => answer.fail(new Error('offline')));
    expect(await screen.findByText(FAILED)).toBeTruthy();
    expectLocked();
    await turn('Save as favourite', false);
    await press('Done');
    await closed();
    expect((await payments(w.repo)).map((t) => t.amount)).toEqual([-3_000]);
  });

  test('a look at Transfer during the save does not lose the message (review, probe A2)', async () => {
    const w = await mount();
    const answer = hold(w.s, 'saveFavourite');
    await type('5');
    await pickCategory('Fuel');
    await turn('Save as favourite', true);
    await tapSave();
    await waitFor(() => expect(w.s.saveFavourite).toHaveBeenCalled());
    await tab('Transfer');
    await act(async () => answer.fail(new Error('offline')));
    expect(await screen.findByText(FAILED)).toBeTruthy();
    expectLocked();
  });

  test('a chip tapped while the payment is written changes nothing (review, probe C)', async () => {
    const w = await mount(async (w) => void (await favourite(w, { name: 'Bread', amount: 500 })));
    const answer = hold(w.s, 'addTransaction');
    await type('3', '000');
    await fireEvent.changeText(screen.getByLabelText('Payee'), 'Careem');
    await turn('Save as favourite', true);
    await tapSave();
    await chip('Bread, 500');
    expect(amount()).toHaveTextContent('3,000');
    await act(async () => answer.goOn());
    await closed();
    expect((await payments(w.repo)).map((t) => t.amount)).toEqual([-3_000]);
    expect((await stored(w.repo)).map((f) => [f.name, f.amount])).toEqual([['Bread', 500], ['Careem', 3_000]]);
  });

  test('closing during the save leaves the screen once (review, probe E)', async () => {
    const w = await mount();
    const answer = hold(w.s, 'addTransaction');
    await type('5');
    await tapSave();
    await press('Close');
    expect(mockBack).toHaveBeenCalledTimes(1);
    await act(async () => answer.goOn());
    await waitFor(async () => expect(await payments(w.repo)).toHaveLength(1));
    expect(mockBack).toHaveBeenCalledTimes(1);
  });

  test('gone from the screen (the phone\'s Back) during the save: it does not leave the next screen', async () => {
    const w = await mount();
    const answer = hold(w.s, 'addTransaction');
    await type('5');
    await tapSave();
    await screen.unmount();
    await act(async () => answer.goOn());
    expect(mockBack).not.toHaveBeenCalled();
  });

  test('a foreign payment whose schedule failed: no chip or tab can start another one (review, probe B)', async () => {
    const w = await mount(async (w) => {
      await favourite(w, { name: 'App', amount: 1_250, accountId: w.usd.id });
      await favourite(w, { name: 'Taxi', amount: 3_000 });
      return { accountId: w.usd.id };
    });
    jest.spyOn(w.s, 'createSchedule').mockRejectedValueOnce(new Error('disk full'));
    await type('5');
    await press('Repeat, Never');
    await press('Every month');
    await press('Save expense');
    await screen.findByText(/^Transaction saved, but the schedule/);
    expect(screen.queryByTestId('favourites')).toBeNull();
    expect(screen.getAllByRole('tab')).toHaveLength(1);
    // What the form shows is what the row and its schedule get, and then the favourite's turn comes with the same row.
    await type('0');
    await press('Save expense');
    await closed();
    const rows = await payments(w.repo);
    const [schedule] = await w.repo.list<ScheduledTransaction>('scheduled_transactions');
    expect(rows.map((t) => [t.amount, t.scheduleId])).toEqual([[-5_000, schedule.id]]);
    expect(schedule.amount).toBe(-5_000);
  });

  test('schedule failed, Repeat off, then the favourite failed: still that one row', async () => {
    const w = await mount(async (w) => ({ accountId: w.usd.id }));
    jest.spyOn(w.s, 'createSchedule').mockRejectedValueOnce(new Error('disk full'));
    jest.spyOn(w.s, 'saveFavourite').mockRejectedValueOnce(new Error('disk full'));
    await type('5');
    await pickCategory('Fuel');
    await press('Repeat, Never');
    await press('Every month');
    await press('Save expense');
    await screen.findByText(/^Transaction saved, but the schedule/);
    await press('Repeat, Every month');
    await press('Never');
    await turn('Save as favourite', true);
    await press('Save expense');
    await screen.findByText(FAILED);
    expectLocked();
    await press('Save favourite');
    await closed();
    expect((await payments(w.repo)).map((t) => [t.amount, t.scheduleId])).toEqual([[-500, null]]);
    expect(await stored(w.repo)).toMatchObject([{ name: 'Fuel', amount: 500 }]);
  });

  test('a payment that failed itself is tried again, and makes no favourite before', async () => {
    const w = await mount();
    jest.spyOn(w.s, 'addTransaction').mockRejectedValueOnce(new Error('disk full'));
    await type('3', '000');
    await fireEvent.changeText(screen.getByLabelText('Payee'), 'Careem');
    await turn('Save as favourite', true);
    await press('Save expense');
    await screen.findByText('disk full');
    expect(await stored(w.repo)).toEqual([]);
    await press('Save expense');
    await closed();
    expect(await payments(w.repo)).toHaveLength(1);
    expect(await stored(w.repo)).toHaveLength(1);
  });
});
