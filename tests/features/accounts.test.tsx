import React from 'react';
import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react-native';
import { createReceiptServices } from '../../src/data/receiptServices';
import type { Repository } from '../../src/data/repository';
import * as receiptRows from '../../src/domain/receipts';
import { today } from '../../src/data/serviceUtils';
import type { Services } from '../../src/data/services';
import type { Account, Category, Subtransaction, Transaction } from '../../src/domain/types';
import { AccountsScreen } from '../../src/features/accounts/AccountsScreen';
import { RegisterScreen } from '../../src/features/accounts/RegisterScreen';
import { DataProvider, useDataReady, useRepo, useServices } from '../../src/features/data';
import { SessionProvider } from '../../src/features/session';
import { testDeviceDb } from '../support/sessionFakes';

// No live rates in tests: only manual rates count.
jest.mock('../../src/platform/fx', () => ({ fetchLiveRates: jest.fn(async () => ({})) }));

const mockPush = jest.fn();
const mockNavigate = jest.fn();
const mockSetParams = jest.fn();
jest.mock('expo-router', () => ({
  ...jest.requireActual('expo-router'),
  useRouter: () => ({ push: mockPush, navigate: mockNavigate, setParams: mockSetParams }),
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

/** Real SQLite repo and services; `seed` runs once data is ready, then `ui` renders. */
async function mount(seed: (s: Services, repo: Repository) => Promise<void>, ui: () => React.ReactNode) {
  const out: Out = {};
  let ready = false;
  const view = { render: () => (ready ? ui() : null) };
  const tree = () => (
    <SessionProvider client={null} deviceDb={testDeviceDb({ 'budget.id': 'b1' })}>
      <DataProvider>
        <Probe out={out}>{view.render}</Probe>
      </DataProvider>
    </SessionProvider>
  );
  const r = await render(tree());
  await waitFor(() => expect(out.services).toBeDefined());
  const { services, repo } = out as Required<Out>;
  await act(async () => {
    await services.seedBudget('Home', ['Groceries', 'Fuel', 'Rent']);
    await seed(services, repo);
  });
  ready = true;
  await r.rerender(tree());
  return { services, repo };
}

const catId = async (repo: Repository, name: string) =>
  (await repo.list<Category>('categories')).find((c) => c.name === name)!.id;
const accountId = async (repo: Repository, name: string) =>
  (await repo.list<Account>('accounts')).find((a) => a.name === name)!.id;
const txs = (repo: Repository, accountId: string) => repo.list<Transaction>('transactions', { accountId });

/** setManualRate, then wait for the provider's rate cache to pick it up (its reload is queued first). */
async function manualRate(services: Services, repo: Repository, rateMilli: number) {
  await services.setManualRate('USD', rateMilli);
  await repo.list('rates');
}

describe('accounts list', () => {
  beforeEach(() => jest.clearAllMocks());

  test('search icon opens /search', async () => {
    await mount(async () => undefined, () => <AccountsScreen />);
    await fireEvent.press(await screen.findByRole('button', { name: 'Search transactions' }));
    expect(mockPush).toHaveBeenCalledWith('/search');
  });

  test('total shows USD at effective rate', async () => {
    await mount(
      async (s, repo) => {
        await manualRate(s, repo, 1_500_000);
        await s.createAccount({ name: 'Cash', type: 'cash', currency: 'IQD', startingBalance: 850_000 });
        await s.createAccount({ name: 'Dollars', type: 'cash', currency: 'USD', startingBalance: 10_000 });
      },
      () => <AccountsScreen />,
    );
    const dollars = await screen.findByRole('button', { name: 'Dollars, $100.00' });
    expect(within(dollars).getByText('≈ 150,000')).toBeTruthy();
    // IQD accounts have no ≈ line.
    expect(within(screen.getByRole('button', { name: 'Cash, 850,000' })).queryByText(/≈/)).toBeNull();
    const total = screen.getByTestId('accounts-total');
    expect(within(total).getByText('Total')).toBeTruthy();
    expect(within(total).getByText('IQD 1,000,000')).toBeTruthy();
  });

  test('total follows a rate change', async () => {
    const { services, repo } = await mount(
      async (s, repo) => {
        await manualRate(s, repo, 1_500_000);
        await s.createAccount({ name: 'Dollars', type: 'cash', currency: 'USD', startingBalance: 10_000 });
      },
      () => <AccountsScreen />,
    );
    await screen.findByText('≈ 150,000');
    await act(() => manualRate(services, repo, 1_310_000));
    expect(await screen.findByText('≈ 131,000')).toBeTruthy();
    expect(within(screen.getByTestId('accounts-total')).getByText('IQD 131,000')).toBeTruthy();
  });

  test('liability account listed under I owe', async () => {
    await mount(
      async (s) => {
        await s.createAccount({ name: 'Cash', type: 'cash', currency: 'IQD', startingBalance: 100_000 });
        await s.createAccount({ name: 'Ali loan', type: 'liability', currency: 'IQD', startingBalance: 250_000 });
      },
      () => <AccountsScreen />,
    );
    const owe = await screen.findByTestId('iowe-section');
    expect(within(owe).getByRole('header', { name: 'I owe' })).toBeTruthy();
    const loan = within(owe).getByRole('button', { name: 'Ali loan, You owe 250,000' });
    // A fact, not an error: ink, not red.
    expect(within(loan).getByText('You owe 250,000')).toHaveStyle({ color: '#15171A' });
    expect(within(owe).getByText('IQD 250,000')).toBeTruthy(); // I owe total
    // Not part of the on-budget list or the total.
    expect(within(screen.getByTestId('budget-accounts')).queryByText('Ali loan')).toBeNull();
    expect(within(screen.getByTestId('accounts-total')).getByText('IQD 100,000')).toBeTruthy();
  });

  test('closed accounts are collapsed until tapped; tapping an account opens its register', async () => {
    const { repo } = await mount(
      async (s) => {
        await s.createAccount({ name: 'Cash', type: 'cash', currency: 'IQD', startingBalance: 0 });
        const old = await s.createAccount({ name: 'Old card', type: 'card', currency: 'IQD', startingBalance: 0 });
        await s.closeAccount(old.id);
      },
      () => <AccountsScreen />,
    );
    await screen.findByRole('button', { name: 'Cash, 0' });
    expect(screen.queryByText('Old card')).toBeNull();
    await fireEvent.press(screen.getByRole('button', { name: 'Closed (1)' }));
    expect(screen.getByRole('button', { name: 'Old card, 0' })).toBeTruthy();
    await fireEvent.press(screen.getByRole('button', { name: 'Cash, 0' }));
    expect(mockPush).toHaveBeenCalledWith({ pathname: '/accounts/[id]', params: { id: await accountId(repo, 'Cash') } });
  });

  test('add account sheet creates an I owe account from the amount owed', async () => {
    const { repo } = await mount(async () => {}, () => <AccountsScreen />);
    await fireEvent.press(await screen.findByRole('button', { name: 'Add account' }));
    const sheet = await screen.findByTestId('add-account-sheet');
    await fireEvent.changeText(within(sheet).getByLabelText('Account name'), 'Ali loan');
    expect(within(sheet).getByText('Starting balance')).toBeTruthy();
    await fireEvent.press(within(sheet).getByRole('button', { name: 'I owe' }));
    expect(within(sheet).getByText('Amount you owe')).toBeTruthy();
    await fireEvent.press(within(sheet).getByText('2'));
    await fireEvent.press(within(sheet).getByText('5'));
    await fireEvent.press(within(sheet).getByRole('button', { name: '0' }));
    await fireEvent.press(within(sheet).getByText('000'));
    await fireEvent.press(within(sheet).getByRole('button', { name: 'Create' }));
    expect(await within(await screen.findByTestId('iowe-section')).findByRole('button', { name: 'Ali loan, You owe 250,000' })).toBeTruthy();
    const loan = (await repo.list<Account>('accounts'))[0];
    expect(loan).toMatchObject({ name: 'Ali loan', type: 'liability', currency: 'IQD' });
    expect((await txs(repo, loan.id))[0]).toMatchObject({ amount: -250_000, categoryId: null });
    expect(screen.queryByTestId('add-account-sheet')).toBeNull();
  });

  test('add account sheet shows the service error (no rate for a currency)', async () => {
    await mount(async () => {}, () => <AccountsScreen />);
    await fireEvent.press(await screen.findByRole('button', { name: 'Add account' }));
    const sheet = await screen.findByTestId('add-account-sheet');
    await fireEvent.changeText(within(sheet).getByLabelText('Account name'), 'Dollars');
    await fireEvent.press(within(sheet).getByRole('button', { name: 'USD' }));
    await fireEvent.press(within(sheet).getByText('5'));
    await fireEvent.press(within(sheet).getByRole('button', { name: 'Create' }));
    expect(await within(sheet).findByText(/No exchange rate for USD/)).toBeTruthy();
  });

  test('needs-category filter lists uncategorised on-budget transactions and opens them for edit', async () => {
    let target = '';
    await mount(
      async (s, repo) => {
        const cash = await s.createAccount({ name: 'Cash', type: 'cash', currency: 'IQD', startingBalance: 100_000 });
        const card = await s.createAccount({ name: 'Card', type: 'card', currency: 'IQD', startingBalance: 0 });
        const loan = await s.createAccount({ name: 'Loan', type: 'liability', currency: 'IQD', startingBalance: 0 });
        const date = today();
        target = (await s.addTransaction({ accountId: cash.id, date, amount: -7_000, payeeName: 'Kiosk' })).id;
        await s.addTransaction({ accountId: card.id, date, amount: -3_000, categoryId: await catId(repo, 'Fuel'), payeeName: 'Station' });
        await s.addTransaction({ accountId: loan.id, date, amount: -9_000, payeeName: 'On the loan' });
        await s.addTransfer({ fromAccountId: cash.id, toAccountId: loan.id, amount: 2_000, date, name: 'Repay Ali' });
        await s.addTransfer({ fromAccountId: cash.id, toAccountId: card.id, amount: 1_000, date, name: 'Top up' });
      },
      () => <AccountsScreen filter="needs-category" />,
    );
    expect(await screen.findByRole('header', { name: 'Needs a category' })).toBeTruthy();
    const kiosk = await screen.findByRole('button', { name: /^Kiosk, −7,000/ });
    expect(screen.getByRole('button', { name: /^Repay Ali, −2,000/ })).toBeTruthy(); // one-sided transfer
    for (const name of ['Station', 'On the loan', 'Top up', 'Starting balance']) expect(screen.queryByText(name)).toBeNull();
    await fireEvent.press(kiosk);
    expect(mockPush).toHaveBeenCalledWith({ pathname: '/add', params: { id: target } });
    await fireEvent.press(screen.getByRole('button', { name: 'All accounts' }));
    expect(mockSetParams).toHaveBeenCalledWith({ filter: undefined, month: undefined });
  });

  test('needs-category lists a split whose parts leave something out, says how much, and drops it once that has a category', async () => {
    let split = { id: '' };
    const { services, repo } = await mount(
      async (s, repo) => {
        const cash = await s.createAccount({ name: 'Cash', type: 'cash', currency: 'IQD', startingBalance: 100_000 });
        const [fuel, rent] = [await catId(repo, 'Fuel'), await catId(repo, 'Rent')];
        split = await s.addTransaction({ accountId: cash.id, date: today(), amount: -9_000, payeeName: 'Bazaar', splits: [{ categoryId: fuel, amount: -5_000 }, { categoryId: rent, amount: -4_000 }] });
        const part = (await repo.list<Subtransaction>('subtransactions', { transactionId: split.id })).find((p) => p.amount === -4_000)!;
        await repo.softDelete('subtransactions', part.id);
      },
      () => <AccountsScreen filter="needs-category" />,
    );
    expect(await screen.findByRole('button', { name: /^Bazaar, −9,000, Cash, IQD 4,000 needs a category/ })).toBeTruthy();
    expect(screen.getByText('IQD 4,000 needs a category')).toBeTruthy();
    const [fuel, rent] = [await catId(repo, 'Fuel'), await catId(repo, 'Rent')];
    await act(async () => void (await services.replaceSplits(split.id, { amount: -9_000, splits: [{ categoryId: fuel, amount: -5_000 }, { categoryId: rent, amount: -4_000 }] })));
    expect(await screen.findByText('Everything has a category.')).toBeTruthy();
  });

  test('needs-category of one month (from its review) says so, and can show the others', async () => {
    const at = (s: Services, accountId: string, date: string, payeeName: string) => s.addTransaction({ accountId, date, amount: -7_000, payeeName });
    let card = '';
    const { services } = await mount(
      async (s) => {
        card = (await s.createAccount({ name: 'Card', type: 'card', currency: 'IQD', startingBalance: 0 })).id;
        await at(s, card, '2026-11-12', 'Kiosk');
        await at(s, card, '2026-10-12', 'Station');
      },
      () => <AccountsScreen filter="needs-category" month="2026-11" />,
    );
    expect(await screen.findByRole('button', { name: /^Kiosk, −7,000/ })).toBeTruthy();
    expect(screen.queryByText('Station')).toBeNull();
    expect(screen.getByText('November 2026')).toBeTruthy();
    await fireEvent.press(screen.getByRole('button', { name: 'Show all months' }));
    expect(mockSetParams).toHaveBeenCalledWith({ month: undefined });
    void services;
  });
});

describe('register', () => {
  test('a payment with photos has one mark, which is read out; it comes and goes with them, and the photos are read once', async () => {
    const ids = { cash: '', with: '', without: '', move: '' };
    const photo = (n: number, transactionId: string) => ({ id: `01900000-0000-7000-8000-00000000000${n}`, transactionId, size: 300_000, width: 1200, height: 1600 });
    const read = jest.spyOn(receiptRows, 'parseReceipts');
    const { repo } = await mount(
      async (s, repo) => {
        ids.cash = (await s.createAccount({ name: 'Cash', type: 'cash', currency: 'IQD', startingBalance: 0 })).id;
        const card = await s.createAccount({ name: 'Card', type: 'card', currency: 'IQD', startingBalance: 0 });
        for (let i = 0; i < 40; i++) await s.addTransaction({ accountId: ids.cash, date: '2026-12-01', amount: -1, name: `n${i}` });
        ids.with = (await s.addTransaction({ accountId: ids.cash, date: '2026-12-02', amount: -7_000, payeeName: 'Shop' })).id;
        ids.without = (await s.addTransaction({ accountId: ids.cash, date: '2026-12-02', amount: -8_000, payeeName: 'Shop' })).id;
        // One that became a transfer keeps its photos, but its form can't show them.
        const move = await s.addTransaction({ accountId: ids.cash, date: '2026-12-02', amount: -9_000 });
        const r = createReceiptServices(repo);
        for (const p of [photo(1, ids.with), photo(2, ids.with), photo(3, move.id)]) await r.addReceipt(p);
        const legs = await s.replaceWithTransfer(move.id, { fromAccountId: ids.cash, toAccountId: card.id, amount: 9_000, date: '2026-12-02' });
        ids.move = legs.find((l) => l.accountId === ids.cash)!.id;
        read.mockClear();
      },
      () => <RegisterScreen id={ids.cash} />,
    );
    const mark = (id: string) => within(screen.getByTestId(`tx-${id}`)).queryByTestId('photo-mark');
    await waitFor(() => expect(mark(ids.with)).toBeTruthy());
    expect(within(screen.getByTestId(`tx-${ids.with}`)).getByRole('button', { name: /^Shop, −7,000, balance [−\d,]+, has a photo$/ })).toBeTruthy();
    expect(mark(ids.without)).toBeNull();
    expect(mark(ids.move)).toBeNull();
    expect(screen.queryAllByLabelText(/has a photo/)).toHaveLength(1);
    expect(read.mock.calls.filter(([rows]) => rows.length > 0)).toHaveLength(1);
    const r = createReceiptServices(repo);
    await act(() => r.removeReceipt(photo(1, '').id));
    expect(mark(ids.with)).toBeTruthy();
    await act(() => r.removeReceipt(photo(2, '').id));
    await waitFor(() => expect(mark(ids.with)).toBeNull());
    read.mockRestore();
  });

  test('the register is there before the photos are, and also when they cannot be read', async () => {
    let id = '';
    jest.spyOn(console, 'warn').mockImplementation(() => {});
    await mount(
      async (s, repo) => {
        id = (await s.createAccount({ name: 'Cash', type: 'cash', currency: 'IQD', startingBalance: 5_000 })).id;
        const list = repo.list.bind(repo);
        jest.spyOn(repo, 'list').mockImplementation((async (t: any, w: any) => (t === 'budget_settings' ? Promise.reject(new Error('no')) : list(t, w))) as typeof repo.list);
      },
      () => <RegisterScreen id={id} />,
    );
    expect(await screen.findByTestId('register-balance')).toHaveTextContent('5,000');
    jest.restoreAllMocks();
  });

  beforeEach(() => jest.clearAllMocks());

  /** Cash: starting 100,000 (cleared), Groceries −20,000 at Carrefour, then −5,000 uncategorised. */
  async function cashRegister() {
    const ids: Record<string, string> = {};
    const ctx = await mount(
      async (s, repo) => {
        const cash = await s.createAccount({ name: 'Cash', type: 'cash', currency: 'IQD', startingBalance: 100_000 });
        ids.cash = cash.id;
        const date = today();
        ids.groceries = (await s.addTransaction({ accountId: cash.id, date, amount: -20_000, payeeName: 'Carrefour', categoryId: await catId(repo, 'Groceries') })).id;
        ids.small = (await s.addTransaction({ accountId: cash.id, date, amount: -5_000, name: 'Bread' })).id;
      },
      () => <RegisterScreen id={ids.cash} />,
    );
    await screen.findByRole('header', { name: 'Cash' });
    return { ...ctx, ids };
  }

  test('running balance after edits', async () => {
    const { services, ids } = await cashRegister();
    const rows = screen.getAllByRole('button', { name: /, balance / }).map((r) => r.props.accessibilityLabel);
    expect(rows).toEqual([
      'Bread, −5,000, balance 75,000',
      'Carrefour, −20,000, balance 80,000',
      'Starting balance, 100,000, balance 100,000',
    ]);
    expect(within(screen.getByTestId(`tx-${ids.groceries}`)).getByText('Groceries')).toBeTruthy();
    expect(within(screen.getByTestId(`tx-${ids.small}`)).getByText('Needs a category')).toBeTruthy();
    expect(screen.getByTestId('register-balance')).toHaveTextContent('75,000');

    await act(async () => {
      await services.updateTransaction(ids.groceries, { amount: -30_000 });
    });
    expect(await screen.findByRole('button', { name: 'Bread, −5,000, balance 65,000' })).toBeTruthy();
    expect(screen.getByRole('button', { name: 'Carrefour, −30,000, balance 70,000' })).toBeTruthy();
    // A back-dated edit moves the row and re-runs the balances.
    await act(async () => {
      await services.updateTransaction(ids.small, { date: '2020-01-01' });
    });
    await waitFor(() =>
      expect(screen.getAllByRole('button', { name: /, balance / }).map((r) => r.props.accessibilityLabel)).toEqual([
        'Carrefour, −30,000, balance 65,000',
        'Starting balance, 100,000, balance 95,000',
        'Bread, −5,000, balance −5,000',
      ]),
    );
    expect(screen.getByTestId('register-balance')).toHaveTextContent('65,000');
  });

  test('tapping a row opens it for edit', async () => {
    const { ids } = await cashRegister();
    await fireEvent.press(screen.getByRole('button', { name: /^Carrefour/ }));
    expect(mockPush).toHaveBeenCalledWith({ pathname: '/add', params: { id: ids.groceries } });
  });

  test('register row shows the category badge', async () => {
    await cashRegister();
    const row = screen.getByRole('button', { name: /^Carrefour/ });
    const glyph = String.fromCodePoint(
      require('@expo/vector-icons/build/vendor/react-native-vector-icons/glyphmaps/Feather.json')['shopping-cart'],
    );
    expect(within(row).getByText(glyph, { includeHiddenElements: true })).toBeTruthy();
    // The uncategorised row has no badge.
    expect(within(screen.getByRole('button', { name: /^Bread/ })).queryByText(glyph, { includeHiddenElements: true })).toBeNull();
  });

  test('an unapproved scheduled row shows the Scheduled tag', async () => {
    const ids: Record<string, string> = {};
    await mount(
      async (s, repo) => {
        const cash = await s.createAccount({ name: 'Cash', type: 'cash', currency: 'IQD', startingBalance: 100_000 });
        ids.cash = cash.id;
        const sch = await s.createSchedule({
          accountId: cash.id, amount: -7_000, name: 'Gym', rule: { freq: 'week', every: 1 }, startDate: today(), remind: false,
        });
        ids.approved = (await repo.list<Transaction>('transactions', { scheduleId: sch.id }))[0].id;
        ids.pending = (await s.addTransaction({ accountId: cash.id, date: today(), amount: -9_000, name: 'Rent', approved: false, scheduleId: sch.id })).id;
        ids.plain = (await s.addTransaction({ accountId: cash.id, date: today(), amount: -1_000, name: 'Tea', approved: false })).id;
      },
      () => <RegisterScreen id={ids.cash} />,
    );
    await screen.findByRole('header', { name: 'Cash' });
    const tag = within(screen.getByTestId(`tx-${ids.pending}`)).getByTestId('scheduled-tag');
    expect(tag).toHaveTextContent('Scheduled');
    // An approved scheduled row, and an unapproved row no schedule made, have no tag.
    expect(within(screen.getByTestId(`tx-${ids.approved}`)).queryByTestId('scheduled-tag')).toBeNull();
    expect(within(screen.getByTestId(`tx-${ids.plain}`)).queryByTestId('scheduled-tag')).toBeNull();
  });

  test('an unapproved captured row shows the Captured tag; an approved one and a scheduled one do not', async () => {
    const ids: Record<string, string> = {};
    await mount(
      async (s) => {
        const cash = await s.createAccount({ name: 'Cash', type: 'cash', currency: 'IQD', startingBalance: 100_000 });
        ids.cash = cash.id;
        const sch = await s.createSchedule({
          accountId: cash.id, amount: -7_000, name: 'Gym', rule: { freq: 'week', every: 1 }, startDate: today(), remind: false,
        });
        const row = { accountId: cash.id, date: today(), categorySource: 'captured' } as const;
        ids.pending = (await s.addTransaction({ ...row, amount: -9_000, name: 'Kiosk', approved: false })).id;
        ids.approved = (await s.addTransaction({ ...row, amount: -1_000, name: 'Tea', approved: true })).id;
        ids.scheduled = (await s.addTransaction({ ...row, amount: -2_000, name: 'Rent', approved: false, scheduleId: sch.id })).id;
      },
      () => <RegisterScreen id={ids.cash} />,
    );
    await screen.findByRole('header', { name: 'Cash' });
    expect(within(screen.getByTestId(`tx-${ids.pending}`)).getByTestId('captured-tag')).toHaveTextContent('Captured');
    expect(screen.getByRole('button', { name: /^Kiosk, .*, Captured$/ })).toBeTruthy();
    expect(screen.getByRole('button', { name: /^Tea, −1,000, balance [\d,]+$/ })).toBeTruthy();
    expect(within(screen.getByTestId(`tx-${ids.scheduled}`)).getByTestId('scheduled-tag')).toHaveTextContent('Scheduled');
    expect(screen.getAllByTestId('captured-tag')).toHaveLength(1);
  });

  test('cleared indicator toggles uncleared ↔ cleared; reconciled rows do not toggle', async () => {
    const { repo, services, ids } = await cashRegister();
    expect(screen.getByText('Cleared 100,000')).toBeTruthy();
    await fireEvent.press(within(screen.getByTestId(`tx-${ids.small}`)).getByRole('button', { name: 'Mark cleared' }));
    await waitFor(async () => expect((await repo.get<Transaction>('transactions', ids.small))!.cleared).toBe('cleared'));
    expect(await screen.findByText('Cleared 95,000')).toBeTruthy();
    await fireEvent.press(within(screen.getByTestId(`tx-${ids.small}`)).getByRole('button', { name: 'Mark uncleared' }));
    await waitFor(async () => expect((await repo.get<Transaction>('transactions', ids.small))!.cleared).toBe('uncleared'));

    await act(async () => {
      await services.reconcileAccount(ids.cash, 100_000, today());
    });
    const [start] = (await txs(repo, ids.cash)).filter((t) => t.name === 'Starting balance');
    const lock = await within(screen.getByTestId(`tx-${start.id}`)).findByLabelText('Reconciled');
    expect(lock.props.accessibilityRole).toBe('image');
    await fireEvent.press(lock);
    expect((await repo.get<Transaction>('transactions', start.id))!.cleared).toBe('reconciled');
  });

  test('search by payee, name, category or amount; uncleared and flagged filters', async () => {
    const { services, ids } = await cashRegister();
    const visible = () => screen.queryAllByRole('button', { name: /, balance / }).map((r) => r.props.accessibilityLabel.split(',')[0]);
    const search = screen.getByLabelText('Search transactions');
    for (const [q, expected] of [
      ['carre', ['Carrefour']],
      ['bread', ['Bread']],
      ['groceries', ['Carrefour']],
      ['20,000', ['Carrefour']],
      ['5000', ['Bread']],
      ['', ['Bread', 'Carrefour', 'Starting balance']],
    ] as const) {
      await fireEvent.changeText(search, q);
      expect(visible()).toEqual(expected);
    }
    await fireEvent.press(screen.getByRole('button', { name: 'Uncleared' }));
    expect(visible()).toEqual(['Bread', 'Carrefour']);
    await act(async () => {
      await services.updateTransaction(ids.groceries, { flag: 'red' });
    });
    await fireEvent.press(screen.getByRole('button', { name: 'Flagged' }));
    await waitFor(() => expect(visible()).toEqual(['Carrefour']));
    await fireEvent.press(screen.getByRole('button', { name: 'All' }));
    expect(visible()).toHaveLength(3);
  });

  test('reconcile no-match creates adjustment', async () => {
    const { repo, ids } = await cashRegister();
    await fireEvent.press(screen.getByRole('button', { name: 'Reconcile' }));
    const sheet = await screen.findByTestId('reconcile-sheet');
    expect(within(sheet).getByText('Is your balance IQD 100,000?')).toBeTruthy(); // the cleared balance
    await fireEvent.press(within(sheet).getByRole('button', { name: 'No' }));
    expect(within(sheet).getByText('Enter your actual balance')).toBeTruthy();
    for (const k of ['9', '5']) await fireEvent.press(within(sheet).getByText(k));
    await fireEvent.press(within(sheet).getByText('000'));
    await fireEvent.press(within(sheet).getByRole('button', { name: 'Save' }));
    expect(await screen.findByText('Adjustment of IQD −5,000 added')).toBeTruthy();
    const rows = await txs(repo, ids.cash);
    const adj = rows.find((t) => t.kind === 'adjustment' && t.name === 'Reconciliation adjustment')!;
    expect(adj).toMatchObject({ amount: -5_000, cleared: 'reconciled' });
    expect(rows.find((t) => t.name === 'Starting balance')!.cleared).toBe('reconciled');
    expect(screen.queryByTestId('reconcile-sheet')).toBeNull();
    expect(await screen.findByText('Cleared 95,000')).toBeTruthy();
  });

  test('reconcile yes locks cleared rows without an adjustment', async () => {
    const { repo, ids } = await cashRegister();
    await fireEvent.press(screen.getByRole('button', { name: 'Reconcile' }));
    await fireEvent.press(within(await screen.findByTestId('reconcile-sheet')).getByRole('button', { name: 'Yes' }));
    await waitFor(() => expect(screen.queryByTestId('reconcile-sheet')).toBeNull());
    const rows = await txs(repo, ids.cash);
    expect(rows.filter((t) => t.kind === 'adjustment').map((t) => [t.name, t.cleared])).toEqual([['Starting balance', 'reconciled']]);
    expect(rows.filter((t) => t.cleared === 'reconciled')).toHaveLength(1);
  });

  test('liability register shows the amount owed and reconciles with a positive amount you owe', async () => {
    let loanId = '';
    const { repo } = await mount(
      async (s) => {
        loanId = (await s.createAccount({ name: 'Ali loan', type: 'liability', currency: 'IQD', startingBalance: 250_000 })).id;
      },
      () => <RegisterScreen id={loanId} />,
    );
    expect(await screen.findByTestId('register-balance')).toHaveTextContent('You owe 250,000');
    await fireEvent.press(screen.getByRole('button', { name: 'Reconcile' }));
    const sheet = await screen.findByTestId('reconcile-sheet');
    expect(within(sheet).getByText('Do you owe IQD 250,000?')).toBeTruthy();
    await fireEvent.press(within(sheet).getByRole('button', { name: 'No' }));
    expect(within(sheet).getByText('Enter the amount you owe')).toBeTruthy();
    for (const k of ['2', '6']) await fireEvent.press(within(sheet).getByText(k));
    await fireEvent.press(within(sheet).getByRole('button', { name: '0' }));
    await fireEvent.press(within(sheet).getByText('000'));
    await fireEvent.press(within(sheet).getByRole('button', { name: 'Save' }));
    expect(await screen.findByTestId('register-balance')).toHaveTextContent('You owe 260,000');
    const adj = (await txs(repo, loanId)).find((t) => t.name === 'Reconciliation adjustment')!;
    expect(adj.amount).toBe(-10_000);
  });

  test('close account refuses a non-zero balance and closes an empty one', async () => {
    const ids: Record<string, string> = {};
    const { repo, services } = await mount(
      async (s) => {
        ids.cash = (await s.createAccount({ name: 'Cash', type: 'cash', currency: 'IQD', startingBalance: 1_000 })).id;
      },
      () => <RegisterScreen id={ids.cash} />,
    );
    await fireEvent.press(await screen.findByRole('button', { name: 'Account actions' }));
    await fireEvent.press(screen.getByRole('button', { name: 'Close account' }));
    await fireEvent.press(screen.getByRole('button', { name: 'Close Cash' }));
    expect(await screen.findByText('Bring the balance to 0 before closing this account.')).toBeTruthy();
    expect((await repo.get<Account>('accounts', ids.cash))!.closed).toBe(false);

    await act(async () => {
      await services.addTransaction({ accountId: ids.cash, date: today(), amount: -1_000 });
    });
    await waitFor(() => expect(screen.getByTestId('register-balance')).toHaveTextContent(/^0$/));
    await fireEvent.press(screen.getByRole('button', { name: 'Close Cash' }));
    await waitFor(async () => expect((await repo.get<Account>('accounts', ids.cash))!.closed).toBe(true));
    expect(mockNavigate).toHaveBeenCalledWith('/accounts');
  });

  test('I8: rename an account from its actions', async () => {
    const ids: Record<string, string> = {};
    const { repo } = await mount(
      async (s) => {
        ids.cash = (await s.createAccount({ name: 'Csah', type: 'cash', currency: 'IQD', startingBalance: 1_000 })).id;
      },
      () => <RegisterScreen id={ids.cash} />,
    );
    await fireEvent.press(await screen.findByRole('button', { name: 'Account actions' }));
    await fireEvent.press(screen.getByRole('button', { name: 'Rename account' }));
    await fireEvent.changeText(screen.getByLabelText('Name'), 'Cash');
    await fireEvent.press(screen.getByRole('button', { name: 'Save' }));
    await waitFor(async () => expect((await repo.get<Account>('accounts', ids.cash))!.name).toBe('Cash'));
    expect(await screen.findByRole('header', { name: 'Cash' })).toBeTruthy();
  });

  test('I8: a closed account can be reopened', async () => {
    const ids: Record<string, string> = {};
    const { repo } = await mount(
      async (s) => {
        ids.old = (await s.createAccount({ name: 'Old', type: 'cash', currency: 'IQD', startingBalance: 0 })).id;
        await s.closeAccount(ids.old);
      },
      () => <RegisterScreen id={ids.old} />,
    );
    await fireEvent.press(await screen.findByRole('button', { name: 'Account actions' }));
    expect(screen.queryByRole('button', { name: 'Close account' })).toBeNull();
    await fireEvent.press(screen.getByRole('button', { name: 'Reopen account' }));
    await waitFor(async () => expect((await repo.get<Account>('accounts', ids.old))!.closed).toBe(false));
  });

  test('I8: delete only an account with nothing but its starting balance; otherwise "Close it instead"', async () => {
    const ids: Record<string, string> = {};
    const { repo, services } = await mount(
      async (s) => {
        ids.cash = (await s.createAccount({ name: 'Cash', type: 'cash', currency: 'IQD', startingBalance: 1_000 })).id;
        await s.addTransaction({ accountId: ids.cash, date: today(), amount: -500 });
      },
      () => <RegisterScreen id={ids.cash} />,
    );
    await fireEvent.press(await screen.findByRole('button', { name: 'Account actions' }));
    await fireEvent.press(screen.getByRole('button', { name: 'Delete account' }));
    expect(await screen.findByText('This account has transactions. Close it instead.')).toBeTruthy();
    expect(screen.queryByRole('button', { name: 'Delete Cash' })).toBeNull();
    await fireEvent.press(screen.getByRole('button', { name: 'Cancel' }));

    const spent = (await txs(repo, ids.cash)).find((t) => t.amount === -500)!;
    await act(() => services.deleteTransaction(spent.id));
    await fireEvent.press(await screen.findByRole('button', { name: 'Account actions' }));
    await fireEvent.press(screen.getByRole('button', { name: 'Delete account' }));
    await fireEvent.press(await screen.findByRole('button', { name: 'Delete Cash' }));
    await waitFor(async () => expect(await repo.get('accounts', ids.cash)).toBeNull());
    expect(await txs(repo, ids.cash)).toEqual([]);
    expect(mockNavigate).toHaveBeenCalledWith('/accounts');
  });

  test('set balance: Save disabled at zero difference; label follows the sign; saves through the service', async () => {
    const { repo, ids } = await cashRegister();
    await fireEvent.press(screen.getByRole('button', { name: 'Set balance' }));
    const sheet = await screen.findByTestId('set-balance-sheet');
    expect(within(sheet).getByTestId('set-balance-entry')).toHaveTextContent('IQD 75,000'); // starts at the current balance
    expect(within(sheet).getByRole('button', { name: 'Save' }).props.accessibilityState.disabled).toBe(true);
    expect(within(sheet).queryByText('Take it from')).toBeNull();
    await fireEvent.press(within(sheet).getByText('000')); // 75,000,000
    expect(within(sheet).getByText('Put it in')).toBeTruthy();
    expect(within(sheet).getByText('Ready to Assign')).toBeTruthy();
    for (let i = 0; i < 7; i++) await fireEvent.press(within(sheet).getByRole('button', { name: 'Delete digit' }));
    await fireEvent.press(within(sheet).getByText('0'));
    expect(within(sheet).getByTestId('set-balance-entry')).toHaveTextContent('IQD 70');
    await fireEvent.press(within(sheet).getByText('000'));
    expect(within(sheet).getByTestId('set-balance-entry')).toHaveTextContent('IQD 70,000');
    expect(within(sheet).getByText('Take it from')).toBeTruthy();
    expect(within(sheet).getByTestId('set-balance-diff')).toHaveTextContent('Difference IQD −5,000');
    await fireEvent.press(within(sheet).getByRole('button', { name: 'Save' }));
    expect(await screen.findByText('Balance set to IQD 70,000')).toBeTruthy();
    const adj = (await txs(repo, ids.cash)).find((t) => t.name === 'Balance adjustment')!;
    expect(adj).toMatchObject({ amount: -5_000, kind: 'adjustment', cleared: 'cleared' });
    expect((await repo.list<Category>('categories')).find((c) => c.id === adj.categoryId)!.systemKey).toBe('rta');
    expect(screen.queryByTestId('set-balance-sheet')).toBeNull();
    await waitFor(() => expect(screen.getByTestId('register-balance')).toHaveTextContent('70,000'));
  });
  test('set balance: an overdrawn account starts empty and Save stays disabled until a key is pressed', async () => {
    const ids: Record<string, string> = {};
    const { repo } = await mount(
      async (s) => {
        ids.cash = (await s.createAccount({ name: 'Cash', type: 'cash', currency: 'IQD', startingBalance: 1_000 })).id;
        await s.addTransaction({ accountId: ids.cash, date: today(), amount: -5_000, name: 'Bread' });
      },
      () => <RegisterScreen id={ids.cash} />,
    );
    await fireEvent.press(await screen.findByRole('button', { name: 'Set balance' }));
    const sheet = await screen.findByTestId('set-balance-sheet');
    expect(within(sheet).getByTestId('set-balance-entry')).toHaveTextContent('IQD 0');
    const save = () => within(sheet).getByRole('button', { name: 'Save' });
    expect(save().props.accessibilityState.disabled).toBe(true); // nothing typed yet
    await fireEvent.press(save());
    expect((await txs(repo, ids.cash)).some((t) => t.name === 'Balance adjustment')).toBe(false);
    await fireEvent.press(within(sheet).getByText('5'));
    expect(save().props.accessibilityState.disabled).toBe(false);
  });

  test('set balance: a liability in credit starts empty and Save stays disabled until a key is pressed', async () => {
    const ids: Record<string, string> = {};
    await mount(
      async (s) => {
        ids.loan = (await s.createAccount({ name: 'Loan', type: 'liability', currency: 'IQD', startingBalance: 0 })).id;
        await s.addTransaction({ accountId: ids.loan, date: today(), amount: 3_000, name: 'Overpaid' });
      },
      () => <RegisterScreen id={ids.loan} />,
    );
    await fireEvent.press(await screen.findByRole('button', { name: 'Set balance' }));
    const sheet = await screen.findByTestId('set-balance-sheet');
    expect(within(sheet).getByTestId('set-balance-entry')).toHaveTextContent('IQD 0');
    expect(within(sheet).getByRole('button', { name: 'Save' }).props.accessibilityState.disabled).toBe(true);
    await fireEvent.press(within(sheet).getByText('5'));
    expect(within(sheet).getByRole('button', { name: 'Save' }).props.accessibilityState.disabled).toBe(false);
  });

  test("set balance: the category picker shows the most-used row from the budget's transactions", async () => {
    await cashRegister();
    await fireEvent.press(screen.getByRole('button', { name: 'Set balance' }));
    const sheet = await screen.findByTestId('set-balance-sheet');
    await fireEvent.press(within(sheet).getByRole('button', { name: 'Delete digit' })); // 7,500: take it from
    expect(within(sheet).getByText('Take it from')).toBeTruthy();
    await fireEvent.press(within(sheet).getByRole('button', { name: 'Category' }));
    const picker = await screen.findByTestId('category-picker');
    expect(within(picker).getByText('Most used')).toBeTruthy();
    expect(within(picker).getByRole('button', { name: 'Groceries' })).toBeTruthy();
  });
});
