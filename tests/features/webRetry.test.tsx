// A new entry on the web, on a connection that comes and goes: the form stays, and saving again doubles nothing.
import React from 'react';
import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react-native';
import AddRoute, { ErrorBoundary } from '../../app/add';
import { createMemoryRepository } from '../../src/data/memoryRepository';
import type { Repository } from '../../src/data/repository';
import { createServices, type Services } from '../../src/data/services';
import type { Account, Category, Payee, ScheduledTransaction, Transaction } from '../../src/domain/types';
import { DataProvider } from '../../src/features/data';
import { SessionProvider } from '../../src/features/session';
import { piecemeal } from '../support/piecemeal';
import { testDeviceDb } from '../support/sessionFakes';

jest.mock('../../src/platform/fx', () => ({ fetchLiveRates: jest.fn(async () => ({})) }));
let mockParams: Record<string, string | undefined> = {};
const mockBack = jest.fn();
jest.mock('expo-router', () => ({
  ...jest.requireActual('expo-router'),
  useRouter: () => ({ back: mockBack, replace: jest.fn(), push: jest.fn(), canGoBack: () => true }),
  useLocalSearchParams: () => mockParams,
}));

class Boundary extends React.Component<{ children: React.ReactNode }, { error: Error | null }> {
  state = { error: null as Error | null };
  static getDerivedStateFromError = (error: Error) => ({ error });
  render() {
    return this.state.error ? <ErrorBoundary error={this.state.error} retry={async () => this.setState({ error: null })} /> : this.props.children;
  }
}

let store: Repository;
let web: ReturnType<typeof piecemeal>;
let seed: Services;
async function mount(params: Record<string, string> = {}, { onPhone = false, before = async () => {} } = {}) {
  mockParams = params;
  store = createMemoryRepository('b1');
  seed = createServices(store, () => 1_500_000);
  await seed.seedBudget('Home', ['Groceries', 'Fuel']);
  await seed.setManualRate('USD', 1_500_000);
  await seed.createAccount({ name: 'Cash', type: 'cash', currency: 'IQD', startingBalance: 0 });
  await seed.createAccount({ name: 'Bank', type: 'cash', currency: 'IQD', startingBalance: 0 });
  await seed.createAccount({ name: 'Dollars', type: 'cash', currency: 'USD', startingBalance: 0 });
  web = piecemeal(store);
  await before();
  await render(
    <SessionProvider client={null} deviceDb={testDeviceDb({ 'budget.id': 'b1' })}>
      <DataProvider repoFactory={() => (onPhone ? store : web.repo)}>
        <Boundary>
          <AddRoute />
        </Boundary>
      </DataProvider>
    </SessionProvider>,
  );
  await screen.findByTestId('amount');
  await act(async () => void (await new Promise((r) => setTimeout(r, 30)))); // what the app writes by itself when it opens
}
const press = (name: string | RegExp) => fireEvent.press(screen.getByRole('button', { name }));
const type = async (...keys: string[]) => {
  for (const k of keys) await fireEvent.press(within(screen.getByTestId('keypad')).getByText(k));
};
const tab = (name: string) => fireEvent.press(screen.getByRole('tab', { name }));
const payments = async () => (await store.list<Transaction>('transactions')).filter((t) => t.kind !== 'adjustment' && t.kind !== 'revaluation');
const amounts = async () => (await payments()).map((t) => t.amount).sort((a, b) => a - b);
const schedules = () => store.list<ScheduledTransaction>('scheduled_transactions');
const closed = () => waitFor(() => expect(mockBack).toHaveBeenCalled());
/** Everything reaches the server, but the answer to write number `at` is lost, and then the connection for a while. */
async function loseAnswer(save: string, at = 1) {
  Object.assign(web.cut, { at, isWritten: true, n: 0 });
  const before = web.cut.n;
  await press(save);
  await screen.findByText(/no answer|couldn't be saved/);
  expect(web.cut.n).toBeGreaterThan(before);
  web.cut.at = Infinity;
}
const readInVain = async () => {
  web.cut.isDown = true;
  await act(async () => {
    web.refresh();
    await new Promise((r) => setTimeout(r, 20));
  });
  web.cut.isDown = false;
};

let warn: jest.SpyInstance;
let error: jest.SpyInstance;
beforeEach(() => {
  mockBack.mockClear();
  warn = jest.spyOn(console, 'warn').mockImplementation(() => {});
  error = jest.spyOn(console, 'error').mockImplementation(() => {});
});
afterEach(() => {
  warn.mockRestore();
  error.mockRestore();
});

test('reading everything again in vain leaves the form as it is, and saving again gives one payment', async () => {
  await mount();
  await type('5', '000');
  await loseAnswer('Save expense');
  await readInVain();
  expect(screen.queryByText("Couldn't load your budget.")).toBeNull();
  expect(screen.getByTestId('amount')).toHaveTextContent('5,000');
  await press('Save expense');
  await closed();
  expect(await amounts()).toEqual([-5000]);
});

test('with Repeat: one schedule and one payment', async () => {
  await mount();
  await type('5', '000');
  await press(/^Repeat, /);
  await press('Every month');
  await loseAnswer('Save expense', 2);
  await press('Save expense');
  await closed();
  expect(await amounts()).toEqual([-5000]);
  expect(await schedules()).toMatchObject([{ enteredCount: 1, amount: -5000 }]);
});

test('an expense, then a transfer after all: only the transfer is there', async () => {
  await mount();
  await type('5', '000');
  await loseAnswer('Save expense');
  await tab('Transfer');
  await fireEvent.press(within(screen.getByTestId('to-accounts')).getByRole('button', { name: 'Bank' }));
  await press('Save transfer');
  await closed();
  expect((await payments()).map((t) => [t.kind, t.amount]).sort()).toEqual([['transfer', -5000], ['transfer', 5000]]);
});

test('a transfer with a fee, and then without one', async () => {
  await mount({ mode: 'transfer' });
  await type('5', '000');
  await fireEvent.press(within(screen.getByTestId('to-accounts')).getByRole('button', { name: 'Bank' }));
  await press(/^Fee, /);
  await type('9');
  await loseAnswer('Save transfer');
  expect(await amounts()).toEqual([-5000, -9, 5000]);
  await fireEvent.press(within(screen.getByTestId('keypad')).getByLabelText('Delete digit'));
  await press('Save transfer');
  await closed();
  expect(await amounts()).toEqual([-5000, 5000]);
});

test('a loan, and the person that it is with', async () => {
  await mount({ mode: 'loan', loan: 'borrowed' });
  await type('5', '000');
  const add = async (name: string) => {
    await fireEvent.changeText(screen.getByLabelText('Name'), name);
    await fireEvent.press(within(screen.getByTestId('add-person-sheet')).getByRole('button', { name: 'Save' }));
  };
  await press(/^(Person|From|To), /);
  if (!screen.queryByTestId('add-person-sheet')) await press(/Add person/);
  Object.assign(web.cut, { at: 1, isWritten: true, n: 0 });
  await add('Aly');
  await screen.findByText('no answer');
  web.cut.at = Infinity;
  await add('Ali');
  await waitFor(() => expect(screen.queryByTestId('add-person-sheet')).toBeNull());
  expect((await store.list<Account>('accounts')).filter((a) => a.type === 'liability').map((a) => a.name)).toEqual(['Ali']);
  await loseAnswer('Save loan');
  await press('Save loan');
  await closed();
  expect(await amounts()).toEqual([-5000, 5000]);
});

test('a new payee whose name was put right: only the right one is there', async () => {
  await mount();
  await type('5', '000');
  await fireEvent.changeText(screen.getByLabelText('Payee'), 'Bakry');
  await loseAnswer('Save expense', 2);
  await fireEvent.changeText(screen.getByLabelText('Payee'), 'Bakery');
  await press('Save expense');
  await closed();
  const payees = await store.list<Payee>('payees');
  expect(payees.map((p) => p.name)).toEqual(['Bakery']);
  expect(await payments()).toMatchObject([{ amount: -5000, payeeId: payees[0].id }]);
});

test('its favourite is there once', async () => {
  await mount();
  await type('5', '000');
  await fireEvent(screen.getByLabelText('Save as favourite'), 'valueChange', true);
  await fireEvent.changeText(screen.getByLabelText('Name'), 'Lunch');
  await loseAnswer('Save expense', 2);
  await press('Save favourite');
  await closed();
  expect((await store.list<{ key: string }>('budget_settings' as never)).filter((s) => s.key.startsWith('favourite:'))).toHaveLength(1);
  expect(await amounts()).toEqual([-5000]);
});

describe('one save at a time', () => {
  /** The next write waits for the end of it. */
  const hold = () => {
    let release!: () => void;
    web.cut.held = new Promise((ok) => (release = ok));
    return async () =>
      act(async () => {
        release();
        await new Promise((r) => setTimeout(r, 30));
      });
  };
  /** Taps without waiting for what they start: that ends only when the answer comes. */
  const tap = (name: string, times = 1) => {
    const { onClick } = screen.getByRole('button', { name }).props;
    return act(async () => {
      for (let i = 0; i < times; i++) onClick({ stopPropagation: () => {}, persist: () => {}, nativeEvent: {} });
      await new Promise((r) => setTimeout(r, 30));
    });
  };
  /** As an owner does who sees nothing happen. */
  const tryOn = async (name: string, save: string) => {
    await tab(name);
    const other = screen.queryByRole('button', { name: save });
    if (other) await fireEvent.press(other);
    await act(async () => void (await new Promise((r) => setTimeout(r, 30))));
  };
  const toBank = () => fireEvent.press(within(screen.getByTestId('to-accounts')).getByRole('button', { name: 'Bank' }));
  const kinds = async () => (await payments()).map((t) => [t.kind, t.amount]).sort();
  const pair = [['transfer', -5000], ['transfer', 5000]];

  test('a transfer, then the Expense tab', async () => {
    await mount({ mode: 'transfer' });
    await type('5', '000');
    await toBank();
    const release = hold();
    await tap('Save transfer');
    expect(screen.getByRole('button', { name: 'Save transfer' })).toBeDisabled();
    await tryOn('Expense', 'Save expense');
    await release();
    await closed();
    expect(await kinds()).toEqual(pair);
  });

  test('a loan, then the Expense tab', async () => {
    await mount({ mode: 'loan', loan: 'borrowed' }, { before: async () => void (await seed.createAccount({ name: 'Ali', type: 'liability', currency: 'IQD', startingBalance: 0 })) });
    await type('5', '000');
    await press('Ali');
    const release = hold();
    await tap('Save loan');
    await tryOn('Expense', 'Save expense');
    await release();
    await closed();
    expect(await kinds()).toEqual(pair);
  });

  test('an expense, then the Transfer tab', async () => {
    await mount();
    await type('5', '000');
    const release = hold();
    await tap('Save expense');
    await tryOn('Transfer', 'Save transfer');
    await release();
    await closed();
    expect(await kinds()).toEqual([['normal', -5000]]);
  });

  test('a double tap', async () => {
    await mount({ mode: 'transfer' });
    await type('5', '000');
    await toBank();
    const release = hold();
    await tap('Save transfer', 2);
    await release();
    await closed();
    expect(await kinds()).toEqual(pair);
    expect(mockBack).toHaveBeenCalledTimes(1);
  });

  test('a transfer that failed, also after a wait, lets the other tabs save', async () => {
    await mount({ mode: 'transfer' });
    await type('5', '000');
    await toBank();
    const release = hold();
    Object.assign(web.cut, { at: 1, isWritten: true, n: 0 });
    await tap('Save transfer');
    await release();
    await screen.findByText('no answer');
    web.cut.at = Infinity;
    await tab('Expense');
    await press('Save expense');
    await closed();
    expect(await kinds()).toEqual([['normal', -5000]]);
  });
});

test.each([['Transfer', 'transfer'], ['Loan', 'loan']])('the %s tab opened while the line is down: it says so, and the form stays', async (name) => {
  await mount();
  await type('5', '000');
  await loseAnswer('Save expense');
  web.cut.isDown = true;
  await tab(name);
  expect(await screen.findByText("Couldn't load your budget. Check your connection.")).toBeTruthy();
  expect(screen.getByTestId('amount')).toHaveTextContent('5,000');
  await press('Try again');
  expect(await screen.findByText("Couldn't load your budget. Check your connection.")).toBeTruthy();
  await tab('Expense');
  expect(await screen.findByText("Couldn't load your budget. Check your connection.")).toBeTruthy();
  web.cut.isDown = false;
  await press('Try again');
  await waitFor(() => expect(screen.queryByText("Couldn't load your budget. Check your connection.")).toBeNull());
  await press('Save expense');
  await closed();
  expect(await amounts()).toEqual([-5000]);
});

describe('the change of a payment', () => {
  const ID = '01a2ad5a-0000-7000-8000-000000000001';
  const captured = async () => {
    const [food] = (await store.list<Category>('categories')).filter((c) => c.name === 'Groceries');
    const [cash] = (await store.list<Account>('accounts')).filter((a) => a.name === 'Cash');
    await seed.addTransaction({ id: ID, accountId: cash.id, date: '2026-12-20', amount: -7000, payeeName: 'Shop', categoryId: food.id, approved: false, categorySource: 'captured' });
    mockParams = { id: ID };
  };
  const edit = (onPhone: boolean) => mount({}, { onPhone, before: captured });

  test('on the phone, saving again after a failed save sends no more than what was changed', async () => {
    await edit(true);
    await type('0');
    const save = jest.spyOn(store, 'transaction').mockRejectedValueOnce(new Error('disk full'));
    await press('Save changes');
    await screen.findByText('disk full');
    save.mockRestore();
    await press('Save changes');
    await closed();
    expect(await store.get('transactions', ID)).toMatchObject({ amount: -70000, categorySource: 'captured' });
    expect(await store.list<Payee>('payees')).toMatchObject([{ defaultCategoryId: null }]);
  });

  test('on the phone, a payment whose schedule failed gets what is shown at the next save', async () => {
    await edit(true);
    const pick = async (name: string) => {
      await press(/^Category, /);
      await fireEvent.changeText(screen.getByLabelText('Search categories'), name);
      await fireEvent.press(screen.getByRole('button', { name }));
    };
    await type('0');
    await pick('Fuel');
    await press(/^Repeat, /);
    await press('Every month');
    const id = async (name: string) => (await store.list<Category>('categories')).find((c) => c.name === name)!.id;
    const transaction = store.transaction;
    let n = 0;
    store.transaction = ((fn: never) => (++n === 2 ? Promise.reject(new Error('disk full')) : transaction(fn))) as Repository['transaction'];
    await press('Save changes');
    await screen.findByText('disk full');
    store.transaction = transaction;
    expect(await store.get('transactions', ID)).toMatchObject({ amount: -70000, categoryId: await id('Fuel') });
    await pick('Groceries');
    await press('Save changes');
    await closed();
    expect(await store.get('transactions', ID)).toMatchObject({ amount: -70000, categoryId: await id('Groceries') });
    expect(await schedules()).toHaveLength(1);
  });
});
