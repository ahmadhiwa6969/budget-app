import React from 'react';
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react-native';
import AddRoute from '../../app/add';
import { currentUndo, endUndo } from '../../src/features/undo/undoOffer';
import { type Repository, Unanswered } from '../../src/data/repository';
import { today } from '../../src/data/serviceUtils';
import type { Services } from '../../src/data/services';
import { occurrenceAt } from '../../src/domain/schedule';
import type { Account, Category, CategoryGroup, Payee, ScheduledTransaction, Subtransaction, Transaction } from '../../src/domain/types';
import { addDays } from '../../src/features/transactions/format';
import { DataProvider, useDataReady, useRepo, useServices } from '../../src/features/data';
import { SessionProvider } from '../../src/features/session';
import { testDeviceDb } from '../support/sessionFakes';

// No live rates in tests: only manual rates count.
jest.mock('../../src/platform/fx', () => ({ fetchLiveRates: jest.fn(async () => ({})) }));

let mockParams: Record<string, string | undefined> = {};
let mockCanGoBack = true;
const mockBack = jest.fn();
const mockReplace = jest.fn();
const mockPush = jest.fn();
jest.mock('expo-router', () => ({
  ...jest.requireActual('expo-router'),
  useRouter: () => ({ back: mockBack, replace: mockReplace, push: mockPush, canGoBack: () => mockCanGoBack }),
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

/**
 * Real SQLite repo and services. `seed` runs once data is ready and returns the route params
 * (it can refer to the ids it created); then the add route renders with them.
 */
async function mount(seed: (s: Services, repo: Repository) => Promise<Record<string, string> | void>) {
  const out: Out = {};
  let ready = false;
  const view = { render: () => (ready ? <AddRoute /> : null) };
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
    mockParams = (await seed(services, repo)) ?? {};
  });
  ready = true;
  await r.rerender(tree());
  await screen.findByTestId('quick-add');
  return { services, repo };
}

/** Pick a category in an open picker by searching for it (flat list). */
const chooseCategory = async (root: Parameters<typeof within>[0], name: string) => {
  const scope = within(root);
  await fireEvent.changeText(scope.getByLabelText('Search categories'), name);
  await fireEvent.press(scope.getByRole('button', { name }));
};
const cat = async (repo: Repository, name: string) => (await repo.list<Category>('categories')).find((c) => c.name === name)!;
const rta = async (repo: Repository) => (await repo.list<Category>('categories', { systemKey: 'rta' }))[0];
const userTxs = async (repo: Repository) =>
  (await repo.list<Transaction>('transactions')).filter((t) => t.kind !== 'adjustment' && t.kind !== 'revaluation');

async function type(...keys: string[]) {
  const pad = screen.getByTestId('keypad');
  for (const k of keys) await fireEvent.press(k === 'back' ? within(pad).getByLabelText('Delete digit') : within(pad).getByText(k));
}
/** Types on the split's own keypad; `part` is chosen first. */
async function typePart(part: number, ...keys: string[]) {
  await fireEvent.press(screen.getByRole('button', { name: new RegExp(`^Part ${part}, `) }));
  const pad = within(screen.getByTestId('split-keypad'));
  for (const k of keys) await fireEvent.press(k === 'back' ? pad.getByLabelText('Delete digit') : pad.getByText(k));
}
const save = (label: string) => screen.getByRole('button', { name: label });

/** setManualRate, then wait for the provider's rate cache to pick it up (its reload is queued first). */
async function manualRate(services: Services, repo: Repository, rateMilli: number) {
  await services.setManualRate('USD', rateMilli);
  await repo.list('rates');
}

const cash = (s: Services) => s.createAccount({ name: 'Cash', type: 'cash', currency: 'IQD', startingBalance: 500_000 });

beforeEach(() => {
  jest.clearAllMocks();
  mockCanGoBack = true;
});

describe('quick add: expense and income', () => {
  test('expense with name only saves (no payee)', async () => {
    const { repo } = await mount(async (s) => void (await cash(s)));
    expect(screen.getByRole('tab', { name: 'Expense', selected: true })).toBeTruthy();
    expect(screen.getByRole('button', { name: 'Save expense' })).toBeDisabled();
    await type('5', '000');
    await fireEvent.changeText(screen.getByLabelText('Name / note'), 'Bread');
    await fireEvent.press(save('Save expense'));
    await waitFor(() => expect(mockBack).toHaveBeenCalled());
    const [t] = await userTxs(repo);
    expect(t).toMatchObject({ amount: -5_000, amountIqd: -5_000, name: 'Bread', payeeId: null, categoryId: null, kind: 'normal', date: today() });
    expect(t.time).toMatch(/^\d{2}:\d{2}$/);
    expect(await repo.list<Payee>('payees')).toHaveLength(0);
  });

  test('000 key then save creates −12,000', async () => {
    const { repo } = await mount(async (s) => void (await cash(s)));
    await type('1', '2', '000');
    expect(screen.getByTestId('amount')).toHaveTextContent('12,000');
    expect(screen.getByTestId('currency')).toHaveTextContent('IQD');
    await fireEvent.press(save('Save expense'));
    await waitFor(() => expect(mockBack).toHaveBeenCalled());
    expect((await userTxs(repo))[0]).toMatchObject({ amount: -12_000, amountIqd: -12_000, rateMilli: 1000 });
  });

  test('income goes to RTA by default', async () => {
    const { repo } = await mount(async (s) => void (await cash(s)));
    await fireEvent.press(screen.getByRole('tab', { name: 'Income' }));
    expect(screen.getByRole('button', { name: /^Category, Ready to Assign/ })).toBeTruthy();
    expect(screen.getByRole('button', { name: 'To, Cash' })).toBeTruthy();
    await type('2', '5', '0', '000');
    await fireEvent.press(save('Save income'));
    await waitFor(() => expect(mockBack).toHaveBeenCalled());
    expect((await userTxs(repo))[0]).toMatchObject({ amount: 250_000, categoryId: (await rta(repo)).id });
  });

  test('payee suggestion prefills its category on the last-used account: amount, payee, Save', async () => {
    const month = today().slice(0, 7);
    const { repo } = await mount(async (s, repo) => {
      const c = await cash(s);
      const card = await s.createAccount({ name: 'Qi Card', type: 'card', currency: 'IQD', startingBalance: 0 });
      const groceries = (await cat(repo, 'Groceries')).id;
      await s.assign(groceries, month, 200_000);
      await s.addTransaction({ accountId: c.id, date: today(), amount: -17_500, payeeName: 'Carrefour', categoryId: groceries });
      for (const amount of [-1_000, -2_000]) await s.addTransaction({ accountId: c.id, date: today(), amount, categoryId: (await cat(repo, 'Fuel')).id });
      for (const amount of [-3_000, -4_000]) await s.addTransaction({ accountId: c.id, date: today(), amount, categoryId: (await cat(repo, 'Rent')).id });
      await s.addTransaction({ accountId: card.id, date: today(), amount: -500, name: 'Last one' });
    });
    // Account defaults to the last used; suggestions are the 2 most-used categories.
    expect(screen.getByRole('button', { name: 'From, Qi Card' })).toBeTruthy();
    const suggested = screen.getByTestId('suggested');
    expect(within(suggested).getAllByRole('button').map((b) => b.props.accessibilityLabel)).toEqual(['Fuel', 'Rent']);

    await type('1', '2', '5', '0', '0');
    await fireEvent.press(within(screen.getByTestId('payee-suggestions')).getByRole('button', { name: 'Carrefour' })); // tap 1
    const row = screen.getByRole('button', { name: /^Category, Groceries/ });
    expect(within(row).getByText('· 182,500 left')).toBeTruthy();
    expect(within(screen.getByTestId('suggested')).getAllByRole('button').map((b) => b.props.accessibilityLabel)).toEqual([
      'Groceries',
      'Fuel',
      'Rent',
    ]);
    await fireEvent.press(save('Save expense')); // tap 2
    await waitFor(() => expect(mockBack).toHaveBeenCalled());
    const saved = (await userTxs(repo)).find((t) => t.amount === -12_500)!;
    const card = (await repo.list<Account>('accounts')).find((a) => a.name === 'Qi Card')!;
    expect(saved).toMatchObject({ accountId: card.id, categoryId: (await cat(repo, 'Groceries')).id });
    expect(saved.payeeId).toBe((await repo.list<Payee>('payees'))[0].id);
  });

  test('typing a payee filters suggestions; a new name creates the payee', async () => {
    const { repo } = await mount(async (s) => {
      const c = await cash(s);
      for (const p of ['Carrefour', 'Car wash', 'Bakery']) await s.addTransaction({ accountId: c.id, date: today(), amount: -1, payeeName: p });
    });
    await fireEvent.changeText(screen.getByLabelText('Payee'), 'car');
    const list = screen.getByTestId('payee-suggestions');
    expect(within(list).getAllByRole('button').map((b) => b.props.accessibilityLabel).sort()).toEqual(['Car wash', 'Carrefour']);
    await fireEvent.changeText(screen.getByLabelText('Payee'), 'Corner shop');
    expect(screen.queryByTestId('payee-suggestions')).toBeNull();
    await type('9');
    await fireEvent.press(save('Save expense'));
    await waitFor(() => expect(mockBack).toHaveBeenCalled());
    expect((await repo.list<Payee>('payees')).map((p) => p.name)).toContain('Corner shop');
  });

  test('category picker and date chips/calendar set the category and date', async () => {
    const { repo } = await mount(async (s) => void (await cash(s)));
    await fireEvent.press(screen.getByRole('button', { name: 'Category, None' }));
    const picker = await screen.findByTestId('category-picker');
    expect(within(picker).queryByRole('button', { name: 'Ready to Assign' })).toBeNull(); // not for an expense
    await chooseCategory(picker, 'Fuel');
    expect(screen.queryByTestId('category-picker')).toBeNull();
    expect(screen.getByRole('button', { name: /^Category, Fuel/ })).toBeTruthy();

    await fireEvent.press(screen.getByRole('button', { name: 'Yesterday' }));
    expect(screen.getByRole('button', { name: 'Yesterday', selected: true })).toBeTruthy();
    await fireEvent.press(screen.getByRole('button', { name: 'Pick a date' }));
    const sheet = await screen.findByTestId('date-sheet');
    const [y, m] = today().split('-');
    await fireEvent.press(within(sheet).getByRole('button', { name: `${y}-${m}-01` }));
    expect(screen.queryByTestId('date-sheet')).toBeNull();
    await type('7');
    await fireEvent.press(save('Save expense'));
    await waitFor(() => expect(mockBack).toHaveBeenCalled());
    expect((await userTxs(repo))[0]).toMatchObject({ date: `${y}-${m}-01`, categoryId: (await cat(repo, 'Fuel')).id });
  });

  test('USD purchase with custom rate stores rateMilli', async () => {
    const { repo } = await mount(async (s, repo) => {
      await manualRate(s, repo, 1_500_000);
      await cash(s);
      const usd = await s.createAccount({ name: 'Dollars', type: 'cash', currency: 'USD', startingBalance: 0 });
      return { accountId: usd.id };
    });
    expect(screen.getByRole('button', { name: 'From, Dollars' })).toBeTruthy();
    expect(screen.getByTestId('currency')).toHaveTextContent('USD');
    expect(screen.getByRole('button', { name: 'Rate, 1 USD = 1,500 IQD' })).toBeTruthy();
    await type('1', '2', '.', '5', '0');
    expect(screen.getByTestId('amount')).toHaveTextContent('12.50');
    await fireEvent.press(screen.getByRole('button', { name: 'Rate, 1 USD = 1,500 IQD' }));
    await fireEvent.changeText(screen.getByLabelText('Rate'), '1480');
    await fireEvent.press(save('Save expense'));
    await waitFor(() => expect(mockBack).toHaveBeenCalled());
    expect((await userTxs(repo))[0]).toMatchObject({ amount: -1_250, rateMilli: 1_480_000, amountIqd: -18_500 });
  });

  test('a foreign account with no rate reads "Set rate" and cannot save until one is entered', async () => {
    const { repo } = await mount(async (s) => {
      const usd = await s.createAccount({ name: 'Dollars', type: 'cash', currency: 'USD', startingBalance: 0 });
      return { accountId: usd.id };
    });
    await type('5');
    expect(save('Save expense')).toBeDisabled();
    await fireEvent.press(screen.getByRole('button', { name: 'Rate, Set rate' }));
    await fireEvent.changeText(screen.getByLabelText('Rate'), '1,310');
    expect(save('Save expense')).toBeEnabled();
    await fireEvent.press(save('Save expense'));
    await waitFor(() => expect(mockBack).toHaveBeenCalled());
    expect((await userTxs(repo))[0]).toMatchObject({ amount: -500, rateMilli: 1_310_000 });
  });

  test('split totals must equal amount (Save disabled otherwise)', async () => {
    const { repo } = await mount(async (s) => void (await cash(s)));
    await type('3', '0', '000');
    await fireEvent.press(screen.getByRole('button', { name: 'Split' }));
    const editor = await screen.findByTestId('split-editor');
    const pick = async (row: number, name: string) => {
      await fireEvent.press(within(editor).getByRole('button', { name: new RegExp(`^Part ${row} category`) }));
      await chooseCategory(editor, name);
    };
    await pick(1, 'Groceries');
    await typePart(1, '2', '0', '000');
    await pick(2, 'Fuel');
    await typePart(2, '5', '000');
    expect(within(editor).getByText('5,000 left to split')).toBeTruthy();
    expect(save('Save expense')).toBeDisabled();
    await typePart(2, 'back', 'back', 'back', 'back', '1', '0', '000');
    expect(within(editor).getByText('All split')).toBeTruthy();
    await fireEvent.press(within(editor).getByRole('button', { name: 'Done' }));
    expect(screen.getByRole('button', { name: /^Category, Split \(2\)/ })).toBeTruthy();
    expect(save('Save expense')).toBeEnabled();
    await fireEvent.press(save('Save expense'));
    await waitFor(() => expect(mockBack).toHaveBeenCalled());
    const [t] = await userTxs(repo);
    expect(t).toMatchObject({ kind: 'split', amount: -30_000, categoryId: null });
    const subs = await repo.list<Subtransaction>('subtransactions', { transactionId: t.id });
    expect(subs.map((x) => [x.categoryId, x.amount]).sort()).toEqual(
      [
        [(await cat(repo, 'Groceries')).id, -20_000],
        [(await cat(repo, 'Fuel')).id, -10_000],
      ].sort(),
    );
  });
});

describe('quick add: transfers', () => {
  test('transfer shortcut prefills and saves pair + fee', async () => {
    const { repo } = await mount(async (s) => {
      const qi = await s.createAccount({ name: 'Qi Card', type: 'card', currency: 'IQD', startingBalance: 500_000 });
      const c = await s.createAccount({ name: 'Cash', type: 'cash', currency: 'IQD', startingBalance: 0 });
      await s.saveShortcut({ name: 'ATM: Qi → Wallet', fromAccountId: qi.id, toAccountId: c.id, amount: 100_000, fee: 1_000 });
      return { mode: 'transfer' };
    });
    await fireEvent.press(within(await screen.findByTestId('shortcuts')).getByRole('button', { name: 'ATM: Qi → Wallet' }));
    expect(screen.getByTestId('amount')).toHaveTextContent('100,000');
    expect(within(screen.getByTestId('from-accounts')).getByRole('button', { name: 'Qi Card', selected: true })).toBeTruthy();
    expect(within(screen.getByTestId('to-accounts')).getByRole('button', { name: 'Cash', selected: true })).toBeTruthy();
    expect(screen.getByRole('button', { name: 'Fee, 1,000' })).toBeTruthy();
    await fireEvent.press(save('Save transfer'));
    await waitFor(() => expect(mockBack).toHaveBeenCalled());
    const accounts = await repo.list<Account>('accounts');
    const id = (n: string) => accounts.find((a) => a.name === n)!.id;
    const rows = await userTxs(repo);
    const fees = (await repo.list<Category>('categories', { systemKey: 'bank_fees' }))[0];
    expect(rows).toHaveLength(3);
    expect(rows.find((t) => t.accountId === id('Qi Card') && t.kind === 'transfer')).toMatchObject({ amount: -100_000, transferAccountId: id('Cash') });
    expect(rows.find((t) => t.accountId === id('Cash'))).toMatchObject({ amount: 100_000, kind: 'transfer' });
    expect(rows.find((t) => t.kind === 'normal')).toMatchObject({ accountId: id('Qi Card'), amount: -1_000, categoryId: fees.id });
    expect(await repo.list('transfer_shortcuts')).toHaveLength(1); // toggle off: no new shortcut
  });

  test('typed transfer with a fee field, cross-currency "You received" and Save as shortcut', async () => {
    const { repo } = await mount(async (s, repo) => {
      await manualRate(s, repo, 1_500_000);
      await s.createAccount({ name: 'FIB', type: 'wallet', currency: 'IQD', startingBalance: 500_000 });
      await s.createAccount({ name: 'Dollars', type: 'cash', currency: 'USD', startingBalance: 0 });
      return { mode: 'transfer' };
    });
    await fireEvent.press(within(screen.getByTestId('from-accounts')).getByRole('button', { name: 'FIB' }));
    await fireEvent.press(within(screen.getByTestId('to-accounts')).getByRole('button', { name: 'Dollars' }));
    await type('1', '4', '8', '000');
    await fireEvent.press(screen.getByRole('button', { name: 'Fee, None' }));
    await type('5', '0', '0');
    await fireEvent.press(screen.getByRole('button', { name: /^You received/ }));
    await type('1', '0', '0');
    expect(screen.getByRole('button', { name: 'You received, $100.00' })).toBeTruthy();
    expect(screen.getByText('Rate 1 USD = 1,480 IQD')).toBeTruthy();
    expect(screen.getByTestId('amount')).toHaveTextContent('148,000');
    expect(screen.getByRole('button', { name: 'Fee, 500' })).toBeTruthy();
    await fireEvent(screen.getByLabelText('Save as shortcut'), 'valueChange', true);
    await fireEvent.press(save('Save transfer'));
    await waitFor(() => expect(mockBack).toHaveBeenCalled());
    const rows = await userTxs(repo);
    expect(rows.map((t) => t.amount).sort((a, b) => a - b)).toEqual([-148_000, -500, 10_000]);
    expect(rows.find((t) => t.amount === 10_000)).toMatchObject({ rateMilli: 1_480_000, amountIqd: 148_000 });
    const [sc] = await repo.list<any>('transfer_shortcuts');
    expect(sc).toMatchObject({ name: 'FIB → Dollars', amount: 148_000, fee: 500 });
  });

  test('liability transfer requires category', async () => {
    const { repo } = await mount(async (s, repo) => {
      await cash(s);
      await s.createAccount({ name: 'Ali loan', type: 'liability', currency: 'IQD', startingBalance: 250_000 });
      const owed = (await repo.list<CategoryGroup>('category_groups')).find((g) => g.name === 'Money owed')!;
      await s.createCategory({ groupId: owed.id, name: 'Debt payments' });
      return { mode: 'transfer' };
    });
    await fireEvent.press(within(screen.getByTestId('from-accounts')).getByRole('button', { name: 'Cash' }));
    await fireEvent.press(within(screen.getByTestId('to-accounts')).getByRole('button', { name: 'Ali loan' }));
    await type('4', '0', '000');
    expect(save('Save transfer')).toBeDisabled();
    const row = screen.getByRole('button', { name: 'Category, Choose' });
    expect(within(row).getByText('Debt payment from Cash')).toBeTruthy();
    await fireEvent.press(row);
    await chooseCategory(await screen.findByTestId('category-picker'), 'Debt payments');
    expect(save('Save transfer')).toBeEnabled();
    await fireEvent.press(save('Save transfer'));
    await waitFor(() => expect(mockBack).toHaveBeenCalled());
    const debt = await cat(repo, 'Debt payments');
    const rows = await userTxs(repo);
    expect(rows.find((t) => t.amount === -40_000)).toMatchObject({ kind: 'transfer', categoryId: debt.id });
    expect(rows.find((t) => t.amount === 40_000)).toMatchObject({ kind: 'transfer', categoryId: null });
  });

  test('deep link mode=transfer opens transfer tab', async () => {
    mockCanGoBack = false;
    await mount(async (s) => {
      await cash(s);
      return { mode: 'transfer' };
    });
    expect(screen.getByRole('tab', { name: 'Transfer', selected: true })).toBeTruthy();
    expect(screen.getByRole('button', { name: 'Save transfer' })).toBeDisabled();
    expect(within(screen.getByTestId('from-accounts')).getByRole('button', { name: 'Cash' })).toBeTruthy();
    // Opened from a widget there is nothing to go back to: closing lands on Plan.
    await fireEvent.press(screen.getByRole('button', { name: 'Close' }));
    expect(mockReplace).toHaveBeenCalledWith('/(tabs)/plan');
  });
});

describe('quick add: edit mode', () => {
  test('edits an expense in place', async () => {
    let id = '';
    const { repo } = await mount(async (s) => {
      const c = await cash(s);
      id = (await s.addTransaction({ accountId: c.id, date: today(), amount: -7_000, payeeName: 'Kiosk' })).id;
      return { id };
    });
    expect(screen.getByTestId('amount')).toHaveTextContent('7,000');
    expect(screen.getByLabelText('Payee')).toHaveDisplayValue('Kiosk');
    await type('back', 'back', 'back', '5', '000');
    await fireEvent.changeText(screen.getByLabelText('Payee'), 'Bakery');
    await fireEvent.press(screen.getByRole('button', { name: 'Category, None' }));
    await chooseCategory(await screen.findByTestId('category-picker'), 'Groceries');
    await fireEvent.press(save('Save changes'));
    await waitFor(() => expect(mockBack).toHaveBeenCalled());
    const rows = await userTxs(repo);
    expect(rows).toHaveLength(1);
    const bakery = (await repo.list<Payee>('payees')).find((p) => p.name === 'Bakery')!;
    expect(rows[0]).toMatchObject({ id, amount: -75_000, payeeId: bakery.id, categoryId: (await cat(repo, 'Groceries')).id });
  });

  test('edits a transfer opened from its receiving side', async () => {
    let ids: string[] = [];
    const { repo } = await mount(async (s) => {
      const qi = await s.createAccount({ name: 'Qi Card', type: 'card', currency: 'IQD', startingBalance: 500_000 });
      const c = await cash(s);
      ids = (await s.addTransfer({ fromAccountId: qi.id, toAccountId: c.id, amount: 50_000, date: today() })).map((t) => t.id);
      return { id: ids[1] };
    });
    expect(screen.getByRole('tab', { name: 'Transfer', selected: true })).toBeTruthy();
    expect(screen.queryByRole('tab', { name: 'Expense' })).toBeNull();
    expect(screen.getByTestId('amount')).toHaveTextContent('50,000');
    expect(within(screen.getByTestId('from-accounts')).getByRole('button', { name: 'Qi Card', selected: true })).toBeTruthy();
    expect(screen.queryByRole('button', { name: /^Fee/ })).toBeNull();
    await type('back', '6');
    await fireEvent.press(save('Save changes'));
    await waitFor(() => expect(mockBack).toHaveBeenCalled());
    const rows = await userTxs(repo);
    expect(rows.map((t) => t.id).sort()).toEqual([...ids].sort());
    expect(rows.map((t) => t.amount).sort((a, b) => a - b)).toEqual([-50_006, 50_006]);
  });

  test('editing a split replaces its parts', async () => {
    let id = '';
    const { repo } = await mount(async (s, repo) => {
      const c = await cash(s);
      id = (
        await s.addTransaction({
          accountId: c.id,
          date: today(),
          amount: -9_000,
          splits: [
            { categoryId: (await cat(repo, 'Groceries')).id, amount: -4_000 },
            { categoryId: (await cat(repo, 'Fuel')).id, amount: -5_000 },
          ],
        })
      ).id;
      return { id };
    });
    expect(screen.getByRole('button', { name: /^Category, Split \(2\)/ })).toBeTruthy();
    await type('000');
    expect(save('Save changes')).toBeDisabled(); // 9,000,000 ≠ 9,000
    await type(...Array<string>(7).fill('back'), '1', '2', '000');
    expect(screen.getByTestId('amount')).toHaveTextContent('12,000');
    await fireEvent.press(screen.getByRole('button', { name: /^Category, Split/ }));
    const editor = await screen.findByTestId('split-editor');
    expect(within(editor).queryByRole('button', { name: "Don't split" })).toBeNull();
    await typePart(2, 'back', 'back', 'back', 'back', '8', '000');
    await fireEvent.press(within(editor).getByRole('button', { name: 'Done' }));
    await fireEvent.press(save('Save changes'));
    await waitFor(() => expect(mockBack).toHaveBeenCalled());
    expect((await repo.get<Transaction>('transactions', id))!).toMatchObject({ kind: 'split', amount: -12_000 });
    const subs = await repo.list<Subtransaction>('subtransactions', { transactionId: id });
    expect(subs.map((x) => x.amount).sort((a, b) => a - b)).toEqual([-8_000, -4_000]);
  });

  test('deleting a reconciled transaction asks first', async () => {
    let id = '';
    const { repo } = await mount(async (s) => {
      const c = await cash(s);
      id = (await s.addTransaction({ accountId: c.id, date: today(), amount: -7_000, name: 'Old' })).id;
      await s.updateTransaction(id, { cleared: 'reconciled' });
      return { id };
    });
    await fireEvent.press(screen.getByRole('button', { name: 'Delete' }));
    expect(await repo.get('transactions', id)).not.toBeNull();
    await fireEvent.press(await screen.findByRole('button', { name: 'Delete anyway' }));
    await waitFor(() => expect(mockBack).toHaveBeenCalled());
    expect(await repo.get('transactions', id)).toBeNull();
  });

  test('adjustments open read-only', async () => {
    let id = '';
    await mount(async (s, repo) => {
      const c = await cash(s);
      id = (await repo.list<Transaction>('transactions', { accountId: c.id }))[0].id;
      return { id };
    });
    expect(screen.getByText('Starting balance')).toBeTruthy();
    expect(screen.getByText(/can't be edited/)).toBeTruthy();
    expect(screen.queryByRole('button', { name: 'Save changes' })).toBeNull();
    expect(screen.queryByRole('button', { name: 'Delete' })).toBeNull();
  });
});

describe('quick add: fix round 1', () => {
  /** Cash plus a Carrefour payee whose learned default is Groceries. */
  const withCarrefour = async (s: Services, repo: Repository) => {
    const c = await cash(s);
    await s.addTransaction({ accountId: c.id, date: today(), amount: -1, payeeName: 'Carrefour', categoryId: (await cat(repo, 'Groceries')).id });
    return c;
  };

  test('a category picked by hand survives choosing a payee', async () => {
    const { repo } = await mount(async (s, repo) => void (await withCarrefour(s, repo)));
    await fireEvent.press(screen.getByRole('button', { name: 'Category, None' }));
    await chooseCategory(await screen.findByTestId('category-picker'), 'Fuel');
    await fireEvent.press(within(screen.getByTestId('payee-suggestions')).getByRole('button', { name: 'Carrefour' }));
    expect(screen.getByRole('button', { name: /^Category, Fuel/ })).toBeTruthy();
    await type('9');
    await fireEvent.press(save('Save expense'));
    await waitFor(() => expect(mockBack).toHaveBeenCalled());
    expect((await userTxs(repo)).find((t) => t.amount === -9)).toMatchObject({ categoryId: (await cat(repo, 'Fuel')).id });
  });

  test('a suggestion chip also counts as an explicit choice', async () => {
    await mount(async (s, repo) => {
      const c = await withCarrefour(s, repo);
      await s.addTransaction({ accountId: c.id, date: today(), amount: -1, categoryId: (await cat(repo, 'Rent')).id });
    });
    await fireEvent.press(within(screen.getByTestId('suggested')).getByRole('button', { name: 'Rent' }));
    await fireEvent.changeText(screen.getByLabelText('Payee'), 'Carrefour');
    expect(screen.getByRole('button', { name: /^Category, Rent/ })).toBeTruthy();
  });

  test('editing: retyping the payee keeps the stored category and teaches the payee nothing', async () => {
    let id = '';
    const { repo } = await mount(async (s, repo) => {
      const c = await withCarrefour(s, repo);
      id = (await s.addTransaction({ accountId: c.id, date: today(), amount: -7_000, payeeName: 'Kiosk', categoryId: (await cat(repo, 'Fuel')).id })).id;
      return { id };
    });
    await fireEvent.changeText(screen.getByLabelText('Payee'), 'Carrefour');
    expect(screen.getByRole('button', { name: /^Category, Fuel/ })).toBeTruthy();
    await fireEvent.press(save('Save changes'));
    await waitFor(() => expect(mockBack).toHaveBeenCalled());
    const payees = await repo.list<Payee>('payees');
    const carrefour = payees.find((p) => p.name === 'Carrefour')!;
    expect(await repo.get<Transaction>('transactions', id)).toMatchObject({ payeeId: carrefour.id, categoryId: (await cat(repo, 'Fuel')).id });
    expect(carrefour.defaultCategoryId).toBe((await cat(repo, 'Groceries')).id);
  });

  test('editing an income keeps the Income tab, a positive sign and its category', async () => {
    let id = '';
    const { repo } = await mount(async (s, repo) => {
      const c = await cash(s);
      id = (await s.addTransaction({ accountId: c.id, date: today(), amount: 100_000, categoryId: (await rta(repo)).id, name: 'Salary' })).id;
      return { id };
    });
    expect(screen.getByRole('tab', { name: 'Income', selected: true })).toBeTruthy();
    expect(screen.getByRole('button', { name: /^Category, Ready to Assign/ })).toBeTruthy();
    await type('5');
    await fireEvent.press(save('Save changes'));
    await waitFor(() => expect(mockBack).toHaveBeenCalled());
    expect(await repo.get<Transaction>('transactions', id)).toMatchObject({ amount: 1_000_005, categoryId: (await rta(repo)).id });
  });

  test('editing an uncategorised income leaves its category empty', async () => {
    let id = '';
    const { repo } = await mount(async (s) => {
      const c = await cash(s);
      id = (await s.addTransaction({ accountId: c.id, date: today(), amount: 50_000, name: 'Refund' })).id;
      return { id };
    });
    expect(screen.getByRole('button', { name: 'Category, None' })).toBeTruthy();
    await fireEvent.changeText(screen.getByLabelText('Name / note'), 'Refund from shop');
    await fireEvent.press(save('Save changes'));
    await waitFor(() => expect(mockBack).toHaveBeenCalled());
    expect(await repo.get<Transaction>('transactions', id)).toMatchObject({ name: 'Refund from shop', categoryId: null, amount: 50_000 });
  });

  test('income on an I owe account defaults to no category', async () => {
    const { repo } = await mount(async (s) => {
      await cash(s);
      const loan = await s.createAccount({ name: 'Ali loan', type: 'liability', currency: 'IQD', startingBalance: 0 });
      return { mode: 'income', accountId: loan.id };
    });
    expect(screen.getByRole('button', { name: 'To, Ali loan' })).toBeTruthy();
    expect(screen.getByRole('button', { name: 'Category, None' })).toBeTruthy();
    await type('5');
    await fireEvent.press(save('Save income'));
    await waitFor(() => expect(mockBack).toHaveBeenCalled());
    expect((await userTxs(repo))[0]).toMatchObject({ amount: 5, categoryId: null });
  });

  test('invalid mode, unknown and closed accountId fall back to the defaults', async () => {
    await mount(async (s) => {
      await cash(s);
      const old = await s.createAccount({ name: 'Old card', type: 'card', currency: 'IQD', startingBalance: 0 });
      await s.closeAccount(old.id);
      return { mode: 'bogus', accountId: old.id };
    });
    expect(screen.getByRole('tab', { name: 'Expense', selected: true })).toBeTruthy();
    expect(screen.getByRole('button', { name: 'From, Cash' })).toBeTruthy();
  });

  test('an unknown accountId falls back too', async () => {
    await mount(async (s) => {
      await cash(s);
      return { accountId: 'nope' };
    });
    expect(screen.getByRole('button', { name: 'From, Cash' })).toBeTruthy();
  });

  test('a failed shortcut save never re-adds the transfer', async () => {
    const { services, repo } = await mount(async (s) => {
      await cash(s);
      await s.createAccount({ name: 'FIB', type: 'wallet', currency: 'IQD', startingBalance: 0 });
      return { mode: 'transfer' };
    });
    jest.spyOn(services, 'saveShortcut').mockRejectedValueOnce(new Error('disk full'));
    await fireEvent.press(within(screen.getByTestId('from-accounts')).getByRole('button', { name: 'Cash' }));
    await fireEvent.press(within(screen.getByTestId('to-accounts')).getByRole('button', { name: 'FIB' }));
    await type('5', '000');
    await fireEvent(screen.getByLabelText('Save as shortcut'), 'valueChange', true);
    await fireEvent.press(save('Save transfer'));
    expect(await screen.findByText("Transfer saved, but the shortcut couldn't be saved.")).toBeTruthy();
    expect(save('Save transfer')).toBeDisabled();
    await fireEvent.press(save('Save transfer'));
    expect(await userTxs(repo)).toHaveLength(2);
    expect(mockBack).not.toHaveBeenCalled();
  });

  test('turning a borrowing into a debt payment drops Ready to Assign', async () => {
    await mount(async (s) => {
      await cash(s);
      await s.createAccount({ name: 'Ali loan', type: 'liability', currency: 'IQD', startingBalance: 0 });
      return { mode: 'transfer' };
    });
    const from = () => screen.getByTestId('from-accounts');
    const to = () => screen.getByTestId('to-accounts');
    await fireEvent.press(within(from()).getByRole('button', { name: 'Ali loan' }));
    await fireEvent.press(within(to()).getByRole('button', { name: 'Cash' }));
    await type('4', '000');
    await fireEvent.press(screen.getByRole('button', { name: 'Category, Choose' }));
    await chooseCategory(await screen.findByTestId('category-picker'), 'Ready to Assign');
    expect(save('Save transfer')).toBeEnabled();
    await fireEvent.press(within(from()).getByRole('button', { name: 'Cash' }));
    await fireEvent.press(within(to()).getByRole('button', { name: 'Ali loan' }));
    expect(screen.getByRole('button', { name: 'Category, Choose' })).toBeTruthy();
    expect(save('Save transfer')).toBeDisabled();
  });

  test('no "no longer exists" screen after a delete', async () => {
    let id = '';
    const { repo } = await mount(async (s) => {
      const c = await cash(s);
      id = (await s.addTransaction({ accountId: c.id, date: today(), amount: -7_000, name: 'Gone' })).id;
      return { id };
    });
    await fireEvent.press(screen.getByRole('button', { name: 'Delete' }));
    await fireEvent.press(await screen.findByRole('button', { name: 'Delete transaction' }));
    await waitFor(() => expect(mockBack).toHaveBeenCalled());
    await waitFor(async () => expect(await repo.get('transactions', id)).toBeNull());
    await act(() => repo.list('transactions'));
    expect(screen.queryByText(/no longer exists/)).toBeNull();
  });

  test('a deletion whose answer was lost, with the connection: the form closes, and Undo is offered in words that fit', async () => {
    let id = '';
    const { services } = await mount(async (s) => {
      const c = await cash(s);
      id = (await s.addTransaction({ accountId: c.id, date: today(), amount: -7_000, name: 'Lost' })).id;
      return { id };
    });
    const { deleteTransaction } = services;
    jest.spyOn(services, 'deleteTransaction').mockImplementationOnce(async (...a) => {
      throw new Unanswered(await deleteTransaction(...a), [], async () => 'done');
    });
    await fireEvent.press(screen.getByRole('button', { name: 'Delete' }));
    await fireEvent.press(await screen.findByRole('button', { name: 'Delete transaction' }));
    await waitFor(() => expect(mockBack).toHaveBeenCalled());
    expect(currentUndo()?.words).toEqual({ done: '1 payment may be deleted', back: 'The payment is as it was.', failed: "The payment couldn't be brought back." });
    await act(async () => endUndo());
  });

  test('I7: delete asks "Delete this transaction?" first; Cancel keeps it', async () => {
    let id = '';
    const { repo } = await mount(async (s) => {
      const c = await cash(s);
      id = (await s.addTransaction({ accountId: c.id, date: today(), amount: -7_000, name: 'Keep me' })).id;
      return { id };
    });
    await fireEvent.press(screen.getByRole('button', { name: 'Delete' }));
    expect(await screen.findByText('Delete this transaction?')).toBeTruthy();
    expect(await repo.get('transactions', id)).not.toBeNull();
    await fireEvent.press(screen.getByRole('button', { name: 'Cancel' }));
    await waitFor(() => expect(screen.queryByText('Delete this transaction?')).toBeNull());
    expect(await repo.get('transactions', id)).not.toBeNull();
    expect(mockBack).not.toHaveBeenCalled();
  });

  test('M1: the Flag toggle in edit mode flags and unflags the row', async () => {
    let id = '';
    const { repo } = await mount(async (s) => {
      const c = await cash(s);
      id = (await s.addTransaction({ accountId: c.id, date: today(), amount: -7_000, name: 'Odd' })).id;
      return { id };
    });
    const flag = screen.getByRole('button', { name: 'Flag' });
    expect(flag).not.toBeSelected();
    await fireEvent.press(flag);
    await waitFor(async () => expect((await repo.get<Transaction>('transactions', id))!.flag).toBe('flag'));
    expect(screen.getByRole('button', { name: 'Flag' })).toBeSelected();
    await fireEvent.press(screen.getByRole('button', { name: 'Flag' }));
    await waitFor(async () => expect((await repo.get<Transaction>('transactions', id))!.flag).toBeNull());
  });

  test('M1: no Flag toggle when adding', async () => {
    await mount(async (s) => {
      await cash(s);
    });
    expect(screen.queryByRole('button', { name: 'Flag' })).toBeNull();
  });

  test('editing a split with money changes writes the new name in the same call', async () => {
    let id = '';
    const { services } = await mount(async (s, repo) => {
      const c = await cash(s);
      id = (
        await s.addTransaction({
          accountId: c.id, date: today(), amount: -9_000,
          splits: [
            { categoryId: (await cat(repo, 'Groceries')).id, amount: -4_000 },
            { categoryId: (await cat(repo, 'Fuel')).id, amount: -5_000 },
          ],
        })
      ).id;
      return { id };
    });
    const update = jest.spyOn(services, 'updateTransaction');
    const replace = jest.spyOn(services, 'replaceSplits');
    await type('back', '8');
    await fireEvent.press(screen.getByRole('button', { name: /^Category, Split/ }));
    const editor = await screen.findByTestId('split-editor');
    await typePart(1, 'back', '8');
    await fireEvent.press(within(editor).getByRole('button', { name: 'Done' }));
    await fireEvent.changeText(screen.getByLabelText('Name / note'), 'Shop');
    await fireEvent.press(save('Save changes'));
    await waitFor(() => expect(mockBack).toHaveBeenCalled());
    expect(update).not.toHaveBeenCalled();
    expect(replace).toHaveBeenCalledWith(id, expect.objectContaining({ amount: -9_008, name: 'Shop' }));
  });
});

describe('quick add: repeat', () => {
  const schedules = (repo: Repository) => repo.list<ScheduledTransaction>('scheduled_transactions');
  const repeatRow = () => screen.getByRole('button', { name: /^Repeat, / });
  const pickRepeat = async (label: string) => {
    await fireEvent.press(repeatRow());
    await fireEvent.press(within(await screen.findByTestId('repeat-sheet')).getByRole('button', { name: label }));
  };
  const remindMe = () => screen.getByLabelText('Remind me');
  const debtSetup = async (s: Services, repo: Repository) => {
    await cash(s);
    await s.createAccount({ name: 'Ali loan', type: 'liability', currency: 'IQD', startingBalance: 250_000 });
    const owed = (await repo.list<CategoryGroup>('category_groups')).find((g) => g.name === 'Money owed')!;
    await s.createCategory({ groupId: owed.id, name: 'Debt payments' });
    return { mode: 'transfer' };
  };

  test('Repeat row offers the spec options', async () => {
    await mount(async (s) => void (await cash(s)));
    expect(repeatRow()).toHaveProperty('props.accessibilityLabel', 'Repeat, Never');
    expect(screen.queryByLabelText('Remind me')).toBeNull();
    expect(screen.queryByRole('button', { name: /^Ends/ })).toBeNull();
    await fireEvent.press(repeatRow());
    const sheet = await screen.findByTestId('repeat-sheet');
    expect(within(sheet).getAllByRole('button').map((b) => b.props.accessibilityLabel)).toEqual([
      'Never',
      'Every week',
      'Every 2 weeks',
      'Every month',
      'Every 3 months',
      'Every year',
      'Custom',
    ]);
  });

  test("saving a repeating expense creates the schedule and today's row", async () => {
    const { repo } = await mount(async (s) => void (await cash(s)));
    await type('4', '0', '0', '000');
    await fireEvent.changeText(screen.getByLabelText('Name / note'), 'Rent');
    await pickRepeat('Every month');
    expect(screen.queryByTestId('repeat-sheet')).toBeNull();
    expect(screen.getByRole('button', { name: 'Repeat, Every month' })).toBeTruthy();
    expect(screen.getByRole('button', { name: 'Ends, Never' })).toBeTruthy();
    await fireEvent.press(save('Save expense'));
    await waitFor(() => expect(mockBack).toHaveBeenCalled());
    const all = await schedules(repo);
    expect(all).toHaveLength(1);
    expect(all[0]).toMatchObject({
      amount: -400_000,
      name: 'Rent',
      rule: { freq: 'month', every: 1 },
      startDate: today(),
      endDate: null,
      maxCount: null,
      remind: true,
      enteredCount: 1,
    });
    const rows = await userTxs(repo);
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({ amount: -400_000, date: today(), scheduleId: all[0].id, approved: true });
  });

  test('Custom every 10 days and Ends after 3 times', async () => {
    const { repo } = await mount(async (s) => void (await cash(s)));
    await type('9');
    await pickRepeat('Custom');
    const sheet = screen.getByTestId('repeat-sheet');
    await fireEvent.changeText(within(sheet).getByLabelText('Every'), '10');
    await fireEvent.press(within(sheet).getByRole('button', { name: 'days' }));
    await fireEvent.press(within(sheet).getByRole('button', { name: 'Done' }));
    expect(screen.getByRole('button', { name: 'Repeat, Every 10 days' })).toBeTruthy();
    await fireEvent.press(screen.getByRole('button', { name: 'Ends, Never' }));
    const ends = await screen.findByTestId('ends-sheet');
    await fireEvent.press(within(ends).getByRole('button', { name: 'After N times' }));
    await fireEvent.changeText(within(ends).getByLabelText('Times'), '3');
    await fireEvent.press(within(ends).getByRole('button', { name: 'Done' }));
    expect(screen.getByRole('button', { name: 'Ends, After 3 times' })).toBeTruthy();
    await fireEvent.press(save('Save expense'));
    await waitFor(() => expect(mockBack).toHaveBeenCalled());
    expect((await schedules(repo))[0]).toMatchObject({ rule: { freq: 'day', every: 10 }, maxCount: 3, endDate: null });
  });

  test('Custom rejects an Every outside 1–99', async () => {
    await mount(async (s) => void (await cash(s)));
    await pickRepeat('Custom');
    const sheet = screen.getByTestId('repeat-sheet');
    await fireEvent.changeText(within(sheet).getByLabelText('Every'), '100');
    expect(within(sheet).getByRole('button', { name: 'Done' })).toBeDisabled();
    await fireEvent.changeText(within(sheet).getByLabelText('Every'), '0');
    expect(within(sheet).getByRole('button', { name: 'Done' })).toBeDisabled();
  });

  test('Ends on a date', async () => {
    const { repo } = await mount(async (s) => void (await cash(s)));
    const yesterday = addDays(today(), -1);
    await type('9');
    await pickRepeat('Every week');
    await fireEvent.press(screen.getByRole('button', { name: 'Yesterday' }));
    await fireEvent.press(screen.getByRole('button', { name: 'Ends, Never' }));
    await fireEvent.press(within(await screen.findByTestId('ends-sheet')).getByRole('button', { name: 'On a date' }));
    await fireEvent.press(within(await screen.findByTestId('date-sheet')).getByRole('button', { name: yesterday }));
    expect(screen.queryByTestId('date-sheet')).toBeNull();
    expect(screen.getByRole('button', { name: /^Ends, On / })).toBeTruthy();
    expect(save('Save expense')).toBeEnabled();
    // The first date moves after the end date: Save is off until it is fixed.
    await fireEvent.press(screen.getByRole('button', { name: 'Today' }));
    expect(screen.getByText('Ends before it starts')).toBeTruthy();
    expect(save('Save expense')).toBeDisabled();
    await fireEvent.press(screen.getByRole('button', { name: 'Yesterday' }));
    expect(screen.queryByText('Ends before it starts')).toBeNull();
    await fireEvent.press(save('Save expense'));
    await waitFor(() => expect(mockBack).toHaveBeenCalled());
    expect((await schedules(repo))[0]).toMatchObject({ startDate: yesterday, endDate: yesterday, maxCount: null });
  });

  test('income defaults Remind me off; expense on', async () => {
    const { repo } = await mount(async (s) => void (await cash(s)));
    await pickRepeat('Every month');
    expect(remindMe()).toHaveProp('value', true);
    await fireEvent.press(screen.getByRole('tab', { name: 'Income' }));
    expect(screen.getByRole('button', { name: 'Repeat, Every month' })).toBeTruthy(); // kept across tabs
    expect(remindMe()).toHaveProp('value', false);
    await fireEvent(remindMe(), 'valueChange', true);
    expect(remindMe()).toHaveProp('value', true);
    await type('5');
    await fireEvent.press(save('Save income'));
    await waitFor(() => expect(mockBack).toHaveBeenCalled());
    expect((await schedules(repo))[0]).toMatchObject({ amount: 5, remind: true });
  });

  test('Repeat is hidden while splitting and for a cross-currency transfer; the Fee row is hidden while repeating', async () => {
    await mount(async (s, repo) => {
      await manualRate(s, repo, 1_500_000);
      await cash(s);
      await s.createAccount({ name: 'FIB', type: 'wallet', currency: 'IQD', startingBalance: 0 });
      await s.createAccount({ name: 'Dollars', type: 'cash', currency: 'USD', startingBalance: 0 });
    });
    expect(repeatRow()).toBeTruthy();
    await fireEvent.press(screen.getByRole('button', { name: 'Split' }));
    await screen.findByTestId('split-editor');
    expect(screen.queryByRole('button', { name: /^Repeat, / })).toBeNull();

    await fireEvent.press(screen.getByRole('tab', { name: 'Transfer' }));
    await fireEvent.press(within(screen.getByTestId('from-accounts')).getByRole('button', { name: 'Cash' }));
    await fireEvent.press(within(screen.getByTestId('to-accounts')).getByRole('button', { name: 'Dollars' }));
    expect(screen.queryByRole('button', { name: /^Repeat, / })).toBeNull();
    await fireEvent.press(within(screen.getByTestId('to-accounts')).getByRole('button', { name: 'FIB' }));
    expect(screen.getByRole('button', { name: 'Fee, None' })).toBeTruthy();
    await pickRepeat('Every week');
    expect(screen.queryByRole('button', { name: /^Fee/ })).toBeNull();
  });

  test('a fee typed before Repeat was turned on is not saved onto the transfer shortcut', async () => {
    const { repo } = await mount(async (s) => {
      await cash(s);
      await s.createAccount({ name: 'FIB', type: 'wallet', currency: 'IQD', startingBalance: 0 });
      return { mode: 'transfer' };
    });
    await fireEvent.press(within(screen.getByTestId('from-accounts')).getByRole('button', { name: 'Cash' }));
    await fireEvent.press(within(screen.getByTestId('to-accounts')).getByRole('button', { name: 'FIB' }));
    await type('4', '0', '000');
    await fireEvent.press(screen.getByRole('button', { name: 'Fee, None' }));
    await type('5', '0', '0');
    expect(screen.getByRole('button', { name: 'Fee, 500' })).toBeTruthy();
    await pickRepeat('Every month');
    expect(screen.queryByRole('button', { name: /^Fee/ })).toBeNull();
    await fireEvent(screen.getByLabelText('Save as shortcut'), 'valueChange', true);
    await fireEvent.press(save('Save transfer'));
    await waitFor(() => expect(mockBack).toHaveBeenCalled());
    const [sc] = await repo.list<any>('transfer_shortcuts');
    expect(sc).toMatchObject({ name: 'Cash → FIB', amount: 40_000, fee: null });
    expect((await userTxs(repo)).map((t) => t.amount).sort((a, b) => a - b)).toEqual([-40_000, 40_000]); // no fee row
  });

  test('repeating transfer to an I owe account saves transferAccountId and category, Remind me on', async () => {
    const { repo } = await mount(debtSetup);
    await fireEvent.press(within(screen.getByTestId('from-accounts')).getByRole('button', { name: 'Cash' }));
    await fireEvent.press(within(screen.getByTestId('to-accounts')).getByRole('button', { name: 'Ali loan' }));
    await type('4', '0', '000');
    await fireEvent.press(screen.getByRole('button', { name: 'Category, Choose' }));
    await chooseCategory(await screen.findByTestId('category-picker'), 'Debt payments');
    await pickRepeat('Every month');
    expect(remindMe()).toHaveProp('value', true);
    await fireEvent.press(save('Save transfer'));
    await waitFor(() => expect(mockBack).toHaveBeenCalled());
    const accounts = await repo.list<Account>('accounts');
    const id = (n: string) => accounts.find((a) => a.name === n)!.id;
    const [sch] = await schedules(repo);
    expect(sch).toMatchObject({
      accountId: id('Cash'),
      transferAccountId: id('Ali loan'),
      categoryId: (await cat(repo, 'Debt payments')).id,
      amount: -40_000,
      remind: true,
      enteredCount: 1,
    });
    const rows = await userTxs(repo);
    expect(rows).toHaveLength(2);
    expect(rows.every((t) => t.kind === 'transfer' && t.scheduleId === sch.id)).toBe(true);
  });

  test('a repeating transfer between two wallets defaults Remind me off', async () => {
    await mount(async (s) => {
      await cash(s);
      await s.createAccount({ name: 'FIB', type: 'wallet', currency: 'IQD', startingBalance: 0 });
      return { mode: 'transfer' };
    });
    await fireEvent.press(within(screen.getByTestId('from-accounts')).getByRole('button', { name: 'Cash' }));
    await fireEvent.press(within(screen.getByTestId('to-accounts')).getByRole('button', { name: 'FIB' }));
    await pickRepeat('Every month');
    expect(remindMe()).toHaveProp('value', false);
  });

  test('editing a plain row with Repeat makes it the first occurrence', async () => {
    let id = '';
    const { repo } = await mount(async (s) => {
      const c = await cash(s);
      id = (await s.addTransaction({ accountId: c.id, date: today(), amount: -7_000, name: 'Gym' })).id;
      return { id };
    });
    await pickRepeat('Every month');
    await fireEvent.press(save('Save changes'));
    await waitFor(() => expect(mockBack).toHaveBeenCalled());
    const [sch] = await schedules(repo);
    expect(sch).toMatchObject({ amount: -7_000, name: 'Gym', enteredCount: 1, startDate: today() });
    const rows = await userTxs(repo);
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({ id, scheduleId: sch.id });
  });

  test('a repeating USD entry with a typed rate saves today\'s row at that rate, linked to the schedule', async () => {
    const { repo } = await mount(async (s, repo) => {
      await manualRate(s, repo, 1_500_000);
      await cash(s);
      const usd = await s.createAccount({ name: 'Dollars', type: 'cash', currency: 'USD', startingBalance: 0 });
      return { accountId: usd.id };
    });
    await type('1', '2', '.', '5', '0');
    await fireEvent.press(screen.getByRole('button', { name: 'Rate, 1 USD = 1,500 IQD' }));
    await fireEvent.changeText(screen.getByLabelText('Rate'), '1480');
    await pickRepeat('Every month');
    await fireEvent.press(save('Save expense'));
    await waitFor(() => expect(mockBack).toHaveBeenCalled());
    const [sch] = await schedules(repo);
    expect(sch).toMatchObject({ amount: -1_250, enteredCount: 1, startDate: today() });
    const rows = await userTxs(repo);
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({ amount: -1_250, rateMilli: 1_480_000, amountIqd: -18_500, scheduleId: sch.id });
    expect(rows[0].time).toMatch(/^\d{2}:\d{2}$/);
  });

  test('a repeating USD entry with no stored rate saves with the typed one', async () => {
    const { repo } = await mount(async (s) => {
      const usd = await s.createAccount({ name: 'Dollars', type: 'cash', currency: 'USD', startingBalance: 0 });
      return { accountId: usd.id };
    });
    await type('5');
    await fireEvent.press(screen.getByRole('button', { name: 'Rate, Set rate' }));
    await fireEvent.changeText(screen.getByLabelText('Rate'), '1,310');
    await pickRepeat('Every week');
    await fireEvent.press(save('Save expense'));
    await waitFor(() => expect(mockBack).toHaveBeenCalled());
    const [sch] = await schedules(repo);
    expect(sch).toMatchObject({ amount: -500, enteredCount: 1 });
    const rows = await userTxs(repo);
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({ amount: -500, rateMilli: 1_310_000, scheduleId: sch.id });
  });

  test('a failed schedule save keeps the row, says so, and a retry links it without adding it again', async () => {
    const { services, repo } = await mount(async (s, repo) => {
      await manualRate(s, repo, 1_500_000);
      const usd = await s.createAccount({ name: 'Dollars', type: 'cash', currency: 'USD', startingBalance: 0 });
      return { accountId: usd.id };
    });
    const create = jest.spyOn(services, 'createSchedule').mockRejectedValueOnce(new Error('boom'));
    const warn = jest.spyOn(console, 'warn').mockImplementation(() => {});
    await type('5');
    await pickRepeat('Every week');
    await fireEvent.press(save('Save expense'));
    expect(await screen.findByText("Transaction saved, but the schedule couldn't be saved. Try again.")).toBeTruthy();
    expect(mockBack).not.toHaveBeenCalled();
    expect(await userTxs(repo)).toHaveLength(1);
    await fireEvent.press(save('Save expense'));
    await waitFor(() => expect(mockBack).toHaveBeenCalled());
    expect(create).toHaveBeenCalledTimes(2);
    const rows = await userTxs(repo);
    expect(rows).toHaveLength(1);
    expect(rows[0].scheduleId).toBe((await schedules(repo))[0].id);
    warn.mockRestore();
  });

  describe('after a failed schedule, the row it left behind', () => {
    const half = async () => {
      let iqd = '';
      const m = await mount(async (s, repo) => {
        await manualRate(s, repo, 1_500_000);
        iqd = (await cash(s)).id;
        const usd = await s.createAccount({ name: 'Dollars', type: 'cash', currency: 'USD', startingBalance: 0 });
        return { accountId: usd.id };
      });
      jest.spyOn(m.services, 'createSchedule').mockRejectedValueOnce(new Error('boom'));
      jest.spyOn(console, 'warn').mockImplementation(() => {});
      await type('5');
      await pickRepeat('Every week');
      await fireEvent.press(save('Save expense'));
      await screen.findByText("Transaction saved, but the schedule couldn't be saved. Try again.");
      const [row] = await userTxs(m.repo);
      return { ...m, iqd, id: row.id };
    };
    const done = async (label = 'Save expense') => {
      await fireEvent.press(save(label));
      await waitFor(() => expect(mockBack).toHaveBeenCalled());
    };
    const toCash = async () => {
      await fireEvent.press(screen.getByRole('button', { name: 'From, Dollars' }));
      await fireEvent.press(within(await screen.findByTestId('account-picker')).getByText('Cash'));
    };
    afterEach(() => jest.restoreAllMocks());

    test('is not added again when Repeat is turned off', async () => {
      const { repo, id } = await half();
      // Another tab would be about another payment, and this one is saved.
      expect(screen.getAllByRole('tab').map((t) => t.props.accessibilityLabel)).toEqual(['Expense']);
      await pickRepeat('Never');
      await done();
      const rows = await userTxs(repo);
      expect(rows.map((t) => [t.id, t.amount, t.scheduleId])).toEqual([[id, -500, null]]);
      expect(await schedules(repo)).toEqual([]);
    });

    test('gets every changed value, and stays the first of the schedule', async () => {
      const { repo, id } = await half();
      await type('0');
      await fireEvent.changeText(screen.getByLabelText('Payee'), 'Netflix');
      await fireEvent.changeText(screen.getByLabelText('Name / note'), 'Films');
      await fireEvent.press(screen.getByRole('button', { name: 'Yesterday' }));
      await fireEvent.press(screen.getByRole('button', { name: /^Rate, / }));
      await fireEvent.changeText(screen.getByLabelText('Rate'), '1400');
      await fireEvent.press(screen.getByRole('button', { name: /^Category, / }));
      await chooseCategory(await screen.findByTestId('category-picker'), 'Rent');
      await done();
      const rows = await userTxs(repo);
      const [sch] = await schedules(repo);
      const payee = (await repo.list<Payee>('payees')).find((p) => p.name === 'Netflix')!;
      expect(rows).toHaveLength(1);
      expect(rows[0]).toMatchObject({
        id,
        amount: -5_000,
        amountIqd: -70_000,
        rateMilli: 1_400_000,
        payeeId: payee.id,
        name: 'Films',
        date: addDays(today(), -1),
        categoryId: (await cat(repo, 'Rent')).id,
        scheduleId: sch.id,
      });
      expect(sch).toMatchObject({ amount: -5_000, payeeId: payee.id, startDate: addDays(today(), -1) });
    });

    test('moves to an account in dinars', async () => {
      const { repo, id, iqd } = await half();
      await toCash();
      await done();
      const rows = await userTxs(repo);
      expect(rows).toHaveLength(1);
      expect(rows[0]).toMatchObject({ id, accountId: iqd, amount: -5, amountIqd: -5, rateMilli: 1000, scheduleId: (await schedules(repo))[0].id });
    });

    test('is not added again when it becomes a split', async () => {
      const { repo, id } = await half();
      await fireEvent.press(screen.getByRole('button', { name: 'Split' }));
      const editor = await screen.findByTestId('split-editor');
      for (const [i, [name, amount]] of [['Rent', '2'], ['Fuel', '3']].entries()) {
        await fireEvent.press(within(editor).getByRole('button', { name: new RegExp(`^Part ${i + 1} category`) }));
        await chooseCategory(editor, name);
        await typePart(i + 1, amount);
      }
      await fireEvent.press(within(editor).getByRole('button', { name: 'Done' }));
      await done();
      const rows = await userTxs(repo);
      expect(rows.map((t) => [t.id, t.kind, t.amount, t.scheduleId])).toEqual([[id, 'split', -500, null]]);
      expect((await repo.list<Subtransaction>('subtransactions')).map((x) => x.amount).sort()).toEqual([-200, -300]);
    });
  });

  test('editing a scheduled row shows Edit schedule, not Repeat', async () => {
    let scheduleId = '';
    await mount(async (s, repo) => {
      const c = await cash(s);
      scheduleId = (
        await s.createSchedule({ accountId: c.id, amount: -5_000, name: 'Gym', rule: { freq: 'week', every: 1 }, startDate: today(), remind: true })
      ).id;
      const [row] = await repo.list<Transaction>('transactions', { scheduleId });
      return { id: row.id };
    });
    expect(screen.queryByRole('button', { name: /^Repeat, / })).toBeNull();
    await fireEvent.press(screen.getByRole('button', { name: 'Schedule, Edit schedule' }));
    expect(mockPush).toHaveBeenCalledWith(`/schedule/${scheduleId}`);
  });

  const PRESET_CAPTION = 'Save to schedule this bill. This transaction becomes the first one.';

  test('Schedule it links the newest row and enters nothing new', async () => {
    const date = addDays(today(), -1);
    let id = '';
    let txCountBefore = 0;
    const { repo } = await mount(async (s, repo) => {
      const c = await cash(s);
      id = (await s.addTransaction({ accountId: c.id, date, amount: -35_000, payeeName: 'Earthlink' })).id;
      txCountBefore = (await repo.list('transactions')).length;
      return { id, repeat: 'month' };
    });
    expect(screen.getByText(PRESET_CAPTION)).toBeTruthy();
    expect(screen.getByRole('button', { name: 'Repeat, Every month' })).toBeTruthy();
    expect(remindMe()).toHaveProp('value', true);
    await fireEvent.press(save('Save changes'));
    await waitFor(() => expect(mockBack).toHaveBeenCalled());
    const all = await schedules(repo);
    expect(all).toHaveLength(1);
    // Anchored on the newest row's day, so the next occurrence is one month after it.
    const shape = { rule: { freq: 'month' as const, every: 1 }, startDate: date, anchorDay: Number(date.slice(8, 10)), endDate: null, maxCount: null };
    expect(all[0]).toMatchObject({ ...shape, enteredCount: 1, amount: -35_000, remind: true, nextDate: occurrenceAt(shape, 1) });
    expect((await repo.get<Transaction>('transactions', id))!.scheduleId).toBe(all[0].id);
    expect(await repo.list('transactions')).toHaveLength(txCountBefore);
  });

  test('setting a preset Repeat back to Never hides the caption and saves no schedule', async () => {
    const { repo } = await mount(async (s) => {
      const c = await cash(s);
      return { id: (await s.addTransaction({ accountId: c.id, date: today(), amount: -7_000 })).id, repeat: 'week' };
    });
    await pickRepeat('Never');
    expect(screen.queryByText(PRESET_CAPTION)).toBeNull();
    await fireEvent.press(save('Save changes'));
    await waitFor(() => expect(mockBack).toHaveBeenCalled());
    expect(await schedules(repo)).toEqual([]);
  });

  test('repeat param is ignored for a row that already has a schedule', async () => {
    await mount(async (s, repo) => {
      const c = await cash(s);
      const { id: scheduleId } = await s.createSchedule({
        accountId: c.id, amount: -5_000, name: 'Gym', rule: { freq: 'week', every: 1 }, startDate: today(), remind: true,
      });
      const [row] = await repo.list<Transaction>('transactions', { scheduleId });
      return { id: row.id, repeat: 'month' };
    });
    expect(screen.queryByText(PRESET_CAPTION)).toBeNull();
    expect(screen.queryByRole('button', { name: /^Repeat, / })).toBeNull();
    expect(screen.getByRole('button', { name: 'Schedule, Edit schedule' })).toBeTruthy();
  });

  test('repeat param is ignored for a split, a transfer, a new entry and an unknown value', async () => {
    const expectNoPreset = () => {
      expect(screen.queryByText(PRESET_CAPTION)).toBeNull();
      expect(screen.queryByRole('button', { name: /^Repeat, Every/ })).toBeNull();
    };
    const seedRow = async (kind: 'split' | 'transfer' | 'plain', s: Services, repo: Repository) => {
      const c = await cash(s);
      if (kind === 'transfer') {
        const fib = await s.createAccount({ name: 'FIB', type: 'card', currency: 'IQD', startingBalance: 0 });
        await s.addTransfer({ fromAccountId: c.id, toAccountId: fib.id, date: today(), amount: 5_000 });
        return (await repo.list<Transaction>('transactions')).find((t) => t.kind === 'transfer')!.id;
      }
      const splits =
        kind === 'split'
          ? [
              { categoryId: (await cat(repo, 'Groceries')).id, amount: -2_000 },
              { categoryId: (await cat(repo, 'Fuel')).id, amount: -3_000 },
            ]
          : undefined;
      return (await s.addTransaction({ accountId: c.id, date: today(), amount: -5_000, splits })).id;
    };
    for (const kind of ['split', 'transfer'] as const) {
      await mount(async (s, repo) => ({ id: await seedRow(kind, s, repo), repeat: 'month' }));
      expectNoPreset();
      await cleanup();
    }
    await mount(async (s) => {
      await cash(s);
      return { repeat: 'month' };
    });
    expectNoPreset();
    await cleanup();
    await mount(async (s, repo) => ({ id: await seedRow('plain', s, repo), repeat: 'day' }));
    expectNoPreset();
  });
});

describe('quick add: approving scheduled rows', () => {
  /** A Gym schedule and one of its rows entered unapproved (as auto-enter does). */
  async function unapproved(s: Services, repo: Repository, transfer = false) {
    const c = await cash(s);
    if (transfer) {
      const bank = await s.createAccount({ name: 'Bank', type: 'card', currency: 'IQD', startingBalance: 0 });
      const sch = await s.createSchedule({
        accountId: c.id, transferAccountId: bank.id, amount: -50_000, rule: { freq: 'month', every: 1 },
        startDate: addDays(today(), 5), remind: false,
      });
      const [from] = await s.addTransfer({
        fromAccountId: c.id, toAccountId: bank.id, amount: 50_000, fee: 0, date: today(), approved: false, scheduleId: sch.id,
      });
      return { id: from.id };
    }
    const sch = await s.createSchedule({
      accountId: c.id, amount: -5_000, name: 'Gym', rule: { freq: 'week', every: 1 }, startDate: addDays(today(), 5), remind: false,
    });
    const row = await s.addTransaction({ accountId: c.id, date: today(), amount: -5_000, name: 'Gym', approved: false, scheduleId: sch.id });
    return { id: row.id };
  }

  test('Approve on an unapproved row approves it and its transfer peer', async () => {
    const { repo } = await mount((s, repo) => unapproved(s, repo, true));
    const rows = await userTxs(repo);
    expect(rows).toHaveLength(2);
    expect(rows.every((r) => !r.approved)).toBe(true);
    await fireEvent.press(screen.getByRole('button', { name: 'Approve' }));
    await waitFor(async () => expect((await userTxs(repo)).every((r) => r.approved)).toBe(true));
    await waitFor(() => expect(screen.queryByRole('button', { name: 'Approve' })).toBeNull());
    expect(mockBack).not.toHaveBeenCalled(); // approving does not close the editor
  });

  test('an approved row has no Approve button', async () => {
    await mount(async (s) => {
      const c = await cash(s);
      return { id: (await s.addTransaction({ accountId: c.id, date: today(), amount: -5_000 })).id };
    });
    expect(screen.queryByRole('button', { name: 'Approve' })).toBeNull();
  });

  test('saving an edit approves the row', async () => {
    const { repo } = await mount((s, repo) => unapproved(s, repo));
    await type('back', '6');
    await fireEvent.press(save('Save changes'));
    await waitFor(() => expect(mockBack).toHaveBeenCalled());
    const [row] = (await userTxs(repo)).filter((t) => t.name === 'Gym');
    expect(row).toMatchObject({ amount: -5_006, approved: true });
  });

  test('saving an edited transfer approves both sides', async () => {
    const { repo } = await mount((s, repo) => unapproved(s, repo, true));
    await fireEvent.press(save('Save changes'));
    await waitFor(() => expect(mockBack).toHaveBeenCalled());
    const rows = await userTxs(repo);
    expect(rows).toHaveLength(2);
    expect(rows.every((r) => r.approved)).toBe(true);
  });
});
