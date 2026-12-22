import React from 'react';
import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react-native';
import AddRoute from '../../app/add';
import { createMemoryRepository } from '../../src/data/memoryRepository';
import type { Repository } from '../../src/data/repository';
import { today } from '../../src/data/serviceUtils';
import { createServices, type Services } from '../../src/data/services';
import { computeBudget } from '../../src/domain/budget';
import { MONEY_OWED_GROUP } from '../../src/domain/starterCategories';
import type { Account, Assignment, Category, CategoryGroup, Subtransaction, Transaction } from '../../src/domain/types';
import { DataProvider, useDataReady, useRepo, useServices } from '../../src/features/data';
import { SessionProvider } from '../../src/features/session';
import { LOAN_KINDS, type LoanKind } from '../../src/features/transactions/loan';
import { applyWidgetEntry } from '../../src/features/widgets/entries';
import { testDeviceDb } from '../support/sessionFakes';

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

const cat = async (repo: Repository, name: string) => (await repo.list<Category>('categories')).find((c) => c.name === name)!;

/** Cash (IQD 500,000); with `people`, also Ali on both sides ("Lent to Ali", and an "I owe" account Mum). */
async function seed(s: Services, repo: Repository, people = true) {
  await s.seedBudget('Home', ['Groceries', 'Fuel']);
  const cash = await s.createAccount({ name: 'Cash', type: 'cash', currency: 'IQD', startingBalance: 500_000 });
  if (!people) return { cash, ali: undefined, mum: undefined };
  const group = (await repo.list<CategoryGroup>('category_groups')).find((g) => g.name === MONEY_OWED_GROUP)!;
  const ali = await s.createCategory({ groupId: group.id, name: 'Lent to Ali' });
  const mum = await s.createAccount({ name: 'Mum', type: 'liability', currency: 'IQD', startingBalance: 100_000 });
  return { cash, ali, mum };
}

/** The add route on the real SQLite repo; `more` runs after seed and may return the route's params. */
async function mount(
  params: Record<string, string> = { mode: 'loan' },
  { people = true, more }: { people?: boolean; more?: (s: Services, repo: Repository) => Promise<Record<string, string> | void> } = {},
) {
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
  const { services, repo } = out as Required<Out>;
  await act(async () => {
    await seed(services, repo, people);
    mockParams = { ...params, ...((await more?.(services, repo)) ?? {}) };
  });
  ready = true;
  await r.rerender(tree());
  await screen.findByTestId('quick-add');
  return { services, repo };
}

const button = (name: string | RegExp) => screen.getByRole('button', { name });
const press = async (name: string | RegExp) => void (await fireEvent.press(button(name)));
async function type(...keys: string[]) {
  const pad = screen.getByTestId('keypad');
  for (const k of keys) await fireEvent.press(within(pad).getByText(k));
}
async function save() {
  await press('Save loan');
  await waitFor(() => expect(mockBack).toHaveBeenCalled());
}
async function pickCategory(name: string) {
  await press(/^Category, /);
  const picker = within(await screen.findByTestId('category-picker'));
  await fireEvent.changeText(picker.getByLabelText('Search categories'), name);
  await fireEvent.press(picker.getByRole('button', { name }));
}

const loanRows = async (repo: Repository) => (await repo.list<Transaction>('transactions')).filter((t) => t.kind !== 'adjustment');

/** The rows a loan wrote (ids and stamps left out, accounts and categories by name) and the budget they give. */
async function outcome(repo: Repository) {
  const [accounts, categories, transactions, subtransactions, assignments] = await Promise.all([
    repo.list<Account>('accounts'),
    repo.list<Category>('categories'),
    repo.list<Transaction>('transactions'),
    repo.list<Subtransaction>('subtransactions'),
    repo.list<Assignment>('assignments'),
  ]);
  const account = (id: string | null) => accounts.find((a) => a.id === id)?.name ?? null;
  const category = (id: string | null) => categories.find((c) => c.id === id)?.name ?? null;
  const view = computeBudget({ accounts, categories, transactions, subtransactions, assignments }, today().slice(0, 7));
  return {
    rows: transactions
      .filter((t) => t.kind !== 'adjustment')
      .map((t) => ({
        account: account(t.accountId), other: account(t.transferAccountId), category: category(t.categoryId), linked: t.transferPeerId !== null,
        amount: t.amount, amountIqd: t.amountIqd, rateMilli: t.rateMilli, kind: t.kind, date: t.date, name: t.name,
        payeeId: t.payeeId, cleared: t.cleared, approved: t.approved, scheduleId: t.scheduleId,
      }))
      .sort((a, b) => a.amount - b.amount),
    rta: view.readyToAssign,
    available: Object.fromEntries(categories.map((c) => [c.name, view.rows[c.id]?.available ?? 0])),
  };
}

beforeEach(() => jest.clearAllMocks());

describe('the Loan tab writes what the widget writes', () => {
  // Ready to Assign starts at 500,000 (Cash); the loan is 25,000.
  const expected: Record<LoanKind, { rta: number; rows: object[]; available: object }> = {
    lent: { rta: 500_000, rows: [{ account: 'Cash', amount: -25_000, category: 'Lent to Ali', kind: 'normal' }], available: { 'Lent to Ali': -25_000 } },
    repaid: { rta: 500_000, rows: [{ account: 'Cash', amount: 25_000, category: 'Lent to Ali', kind: 'normal' }], available: { 'Lent to Ali': 25_000 } },
    borrowed: {
      rta: 525_000,
      rows: [
        { account: 'Mum', other: 'Cash', amount: -25_000, category: null, kind: 'transfer', linked: true },
        { account: 'Cash', other: 'Mum', amount: 25_000, category: 'Inflow: Ready to Assign', kind: 'transfer', linked: true },
      ],
      available: {},
    },
    paidBack: {
      rta: 500_000,
      rows: [
        { account: 'Cash', other: 'Mum', amount: -25_000, category: 'Fuel', kind: 'transfer', linked: true },
        { account: 'Mum', other: 'Cash', amount: 25_000, category: null, kind: 'transfer', linked: true },
      ],
      available: { Fuel: -25_000 },
    },
  };

  test.each(LOAN_KINDS)('$label', async ({ kind, label }) => {
    const { repo } = await mount();
    await press(label);
    expect(screen.getByRole('button', { name: label, selected: true })).toBeTruthy();
    await type('2', '5', '000');
    expect(button('Save loan')).toBeDisabled(); // no person yet
    await press(kind === 'lent' || kind === 'repaid' ? 'Ali' : 'Mum');
    if (kind === 'paidBack') {
      expect(button('Save loan')).toBeDisabled(); // no category yet
      await pickCategory('Fuel');
    }
    await save();
    const app = await outcome(repo);
    expect(app).toMatchObject(expected[kind]);

    // The same entry through the widget, on an identical budget.
    const other = createMemoryRepository('b1');
    const getRate = () => 1000;
    const services = createServices(other, getRate);
    const { cash, ali, mum } = await seed(services, other);
    const result = await applyWidgetEntry(
      { repo: other, services, budgetId: 'b1', getRate },
      {
        clientId: 'w1', budgetId: 'b1', kind, amount: 25_000, accountId: cash.id, date: today(),
        personId: kind === 'lent' || kind === 'repaid' ? ali!.id : mum!.id,
        categoryId: kind === 'paidBack' ? (await cat(other, 'Fuel')).id : undefined,
      },
    );
    expect(result.ok).toBe(true);
    expect(await outcome(other)).toEqual(app);
  });
});

describe('the form', () => {
  test('the tab comes after Transfer, starts on Lent and has no Repeat; note, account and date are saved', async () => {
    const { repo } = await mount({}, { more: async (s) => void (await s.createAccount({ name: 'Qi Card', type: 'card', currency: 'IQD', startingBalance: 0 })) });
    expect(screen.getAllByRole('tab').map((t) => t.props.accessibilityLabel)).toEqual(['Expense', 'Income', 'Transfer', 'Loan']);
    await fireEvent.press(screen.getByRole('tab', { name: 'Loan' }));
    expect(screen.getByRole('button', { name: 'Lent', selected: true })).toBeTruthy();
    expect(screen.queryByRole('button', { name: /^Repeat/ })).toBeNull();
    await type('7');
    await press('Ali');
    await fireEvent.changeText(screen.getByLabelText('Name / note'), 'Taxi');
    await press(/^From, /);
    // Only the user's own accounts are offered.
    const picker = within(await screen.findByTestId('account-picker'));
    expect(picker.queryByText('Mum')).toBeNull();
    await fireEvent.press(picker.getByText('Qi Card'));
    await press('Yesterday');
    await save();
    const [row] = await loanRows(repo);
    const accounts = await repo.list<Account>('accounts');
    expect(row).toMatchObject({ name: 'Taxi', accountId: accounts.find((a) => a.name === 'Qi Card')!.id });
    expect(row.date < today()).toBe(true);
    expect(row.time).toMatch(/^\d\d:\d\d$/);
  });

  test.each(LOAN_KINDS)('mode=loan&loan=$kind opens on $label; an unknown choice opens on Lent', async ({ kind, label }) => {
    await mount({ mode: 'loan', loan: kind });
    expect(screen.getByRole('tab', { name: 'Loan', selected: true })).toBeTruthy();
    expect(screen.getByRole('button', { name: label, selected: true })).toBeTruthy();
  });

  test('an unknown choice in the link opens on Lent', async () => {
    await mount({ mode: 'loan', loan: 'nope' });
    expect(screen.getByRole('button', { name: 'Lent', selected: true })).toBeTruthy();
  });

  test('a failed save shows the error, and saving again (even with a double tap) writes one loan', async () => {
    const { repo, services } = await mount();
    await press('Ali');
    await type('9');
    const add = jest.spyOn(services, 'addTransaction').mockRejectedValueOnce(new Error('No connection'));
    await press('Save loan');
    expect(await screen.findByText('No connection')).toBeTruthy();
    expect(await loanRows(repo)).toHaveLength(0);
    const { onClick } = button('Save loan').props;
    const tap = { stopPropagation: () => {}, persist: () => {}, nativeEvent: {} };
    await act(async () => {
      onClick(tap);
      onClick(tap); // before the first tap has rendered
    });
    await waitFor(() => expect(mockBack).toHaveBeenCalled());
    expect(await loanRows(repo)).toHaveLength(1);
    add.mockRestore();
  });

  test('editing a loan row offers no Loan tab', async () => {
    await mount({}, {
      more: async (s, repo) => {
        const cash = (await repo.list<Account>('accounts')).find((a) => a.name === 'Cash')!;
        return { id: (await s.addTransaction({ accountId: cash.id, amount: -5, categoryId: (await cat(repo, 'Lent to Ali')).id, date: today() })).id };
      },
    });
    expect(screen.queryByRole('tab', { name: 'Loan' })).toBeNull();
    expect(screen.getByRole('tab', { name: 'Expense', selected: true })).toBeTruthy();
  });

  test('Paid back starts on the category of the last payment to that person', async () => {
    const { repo } = await mount({ mode: 'loan', loan: 'paidBack' }, {
      more: async (s, repo) => {
        const accounts = await repo.list<Account>('accounts');
        const id = (name: string) => accounts.find((a) => a.name === name)!.id;
        await s.addTransfer({ fromAccountId: id('Cash'), toAccountId: id('Mum'), amount: 1_000, date: '2026-01-05', categoryId: (await cat(repo, 'Fuel')).id });
      },
    });
    expect(button('Category, Choose')).toBeTruthy();
    await press('Mum');
    expect(button('Category, Fuel')).toBeTruthy();
    await type('9');
    await save();
    const fuel = (await cat(repo, 'Fuel')).id;
    expect((await loanRows(repo)).find((t) => t.amount === -9)).toMatchObject({ categoryId: fuel });
  });
});

describe('different currencies', () => {
  const dollars = async (s: Services) => void (await s.createAccount({ name: 'Sam', type: 'liability', currency: 'USD', startingBalance: 0 }));

  test('Borrowed: the amount is in the person\'s currency and "You received" is typed, never converted', async () => {
    const { repo } = await mount({ mode: 'loan', loan: 'borrowed' }, {
      more: async (s, repo) => {
        await dollars(s);
        await s.setManualRate('USD', 1_310_000);
        await repo.list('rates');
      },
    });
    await press('Sam');
    expect(screen.getByTestId('currency')).toHaveTextContent('USD');
    await type('1', '0', '0');
    expect(button('Save loan')).toBeDisabled();
    await press('You received, None');
    await type('1', '4', '8', '000');
    expect(screen.getByTestId('amount')).toHaveTextContent('100.00');
    expect(screen.getByText('Rate 1 USD = 1,480 IQD')).toBeTruthy();
    await save();
    const rows = await loanRows(repo);
    expect(rows.find((t) => t.amount < 0)).toMatchObject({ amount: -10_000, amountIqd: -148_000 });
    expect(rows.find((t) => t.amount > 0)).toMatchObject({ amount: 148_000, amountIqd: 148_000 });
  });

  test('changing the person or the choice clears the typed received amount', async () => {
    await mount({ mode: 'loan', loan: 'borrowed' }, {
      more: async (s) => {
        await dollars(s);
        await s.createAccount({ name: 'Zed', type: 'liability', currency: 'USD', startingBalance: 0 });
        await s.setManualRate('USD', 1_310_000);
      },
    });
    const typeReceived = async () => {
      await press(/^You received, /);
      await type('5', '000');
      expect(button(/^You received, /)).not.toHaveTextContent(/None/);
    };
    await press('Sam');
    await typeReceived();
    await press('Zed');
    expect(button('You received, None')).toBeTruthy();
    await typeReceived();
    await press('Paid back');
    expect(button('They received, None')).toBeTruthy();
  });

  test('Paid back: "They received" is in the person\'s currency', async () => {
    const { repo } = await mount({ mode: 'loan', loan: 'paidBack' }, {
      more: async (s, repo) => {
        await dollars(s);
        await s.setManualRate('USD', 1_310_000);
        await repo.list('rates');
      },
    });
    await press('Sam');
    await pickCategory('Fuel');
    await type('1', '5', '0', '000');
    expect(button('Save loan')).toBeDisabled();
    await press('They received, None');
    await type('1', '0', '0');
    await save();
    expect((await loanRows(repo)).map((t) => t.amount).sort((a, b) => a - b)).toEqual([-150_000, 10_000]);
  });

  test('Lent from a USD account needs a rate, as an expense does', async () => {
    const { repo } = await mount({ mode: 'loan' }, {
      more: async (s) => ({ accountId: (await s.createAccount({ name: 'Dollars', type: 'cash', currency: 'USD', startingBalance: 0 })).id }),
    });
    await press('Ali');
    await type('1', '0');
    expect(button('Save loan')).toBeDisabled();
    await press('Rate, Set rate');
    await fireEvent.changeText(screen.getByLabelText('Rate'), '1500');
    await save();
    expect((await loanRows(repo))[0]).toMatchObject({ amount: -1_000, amountIqd: -15_000, rateMilli: 1_500_000 });
  });
});

describe('adding a person', () => {
  const addPerson = async (name: string) => {
    await press('Add person');
    const sheet = await screen.findByTestId('add-person-sheet');
    await fireEvent.changeText(within(sheet).getByLabelText('Name'), name);
    await fireEvent.press(within(sheet).getByRole('button', { name: 'Save' }));
    await waitFor(() => expect(screen.queryByTestId('add-person-sheet')).toBeNull());
  };

  test('with no people: says so, and Lent creates "Lent to {name}" in Money owed and picks it', async () => {
    const { repo } = await mount({ mode: 'loan' }, { people: false });
    expect(screen.getByText('No one owes you yet. Add the person first.')).toBeTruthy();
    await type('5');
    await addPerson(' Sara ');
    expect(await screen.findByRole('button', { name: 'Sara', selected: true })).toBeTruthy();
    await save();
    const c = await cat(repo, 'Lent to Sara');
    expect((await repo.get<CategoryGroup>('category_groups', c.groupId))!.name).toBe(MONEY_OWED_GROUP);
    expect((await loanRows(repo))[0]).toMatchObject({ amount: -5, categoryId: c.id });
  });

  test('with no people: Borrowed creates an "I owe" account in the chosen currency', async () => {
    const { repo } = await mount({ mode: 'loan', loan: 'borrowed' }, { people: false });
    expect(screen.getByText("You don't owe anyone yet. Add the person first.")).toBeTruthy();
    await press('Add person');
    const sheet = within(await screen.findByTestId('add-person-sheet'));
    expect(sheet.getByRole('button', { name: 'IQD', selected: true })).toBeTruthy();
    await fireEvent.press(sheet.getByRole('button', { name: 'USD' }));
    await fireEvent.changeText(sheet.getByLabelText('Name'), 'Sara');
    await fireEvent.press(sheet.getByRole('button', { name: 'Save' }));
    expect(await screen.findByRole('button', { name: 'Sara', selected: true })).toBeTruthy();
    expect((await repo.list<Account>('accounts')).find((a) => a.name === 'Sara')).toMatchObject({ type: 'liability', currency: 'USD' });
  });

  test('a known name (any case, with or without the prefix) is picked, not added again', async () => {
    const { repo } = await mount();
    const before = (await repo.list('categories')).length;
    await addPerson('ali');
    expect(await screen.findByRole('button', { name: 'Ali', selected: true })).toBeTruthy();
    await addPerson('lent to ALI');
    expect(await repo.list('categories')).toHaveLength(before);
    await press('Borrowed');
    const accounts = (await repo.list('accounts')).length;
    await addPerson('mum ');
    expect(await screen.findByRole('button', { name: 'Mum', selected: true })).toBeTruthy();
    expect(await repo.list('accounts')).toHaveLength(accounts);
  });

  test('a hidden category or closed account of that name comes back instead of a second one', async () => {
    const { repo } = await mount({ mode: 'loan' }, {
      more: async (s, repo) => {
        await s.hideCategory((await cat(repo, 'Lent to Ali')).id);
        await s.closeAccount((await repo.list<Account>('accounts')).find((a) => a.name === 'Mum')!.id);
      },
    });
    expect(screen.queryByRole('button', { name: 'Ali' })).toBeNull();
    await addPerson('Ali');
    expect(await screen.findByRole('button', { name: 'Ali', selected: true })).toBeTruthy();
    await press('Paid back');
    await addPerson('Mum');
    expect(await screen.findByRole('button', { name: 'Mum', selected: true })).toBeTruthy();
    expect((await repo.list<Category>('categories')).filter((c) => c.name === 'Lent to Ali')).toMatchObject([{ hidden: false }]);
    expect((await repo.list<Account>('accounts')).filter((a) => a.name === 'Mum')).toMatchObject([{ closed: false }]);
  });

  test('says before saving that a hidden or closed person comes back', async () => {
    await mount({ mode: 'loan' }, {
      more: async (s, repo) => {
        await s.hideCategory((await cat(repo, 'Lent to Ali')).id);
        await s.closeAccount((await repo.list<Account>('accounts')).find((a) => a.name === 'Mum')!.id);
      },
    });
    await press('Add person');
    await fireEvent.changeText(screen.getByLabelText('Name'), 'Ali');
    expect(screen.getByText('Already added. They are hidden. Save shows them again and picks them.')).toBeTruthy();
    await fireEvent.press(screen.getByLabelText('Close sheet'));
    await press('Borrowed');
    await press('Add person');
    await fireEvent.changeText(screen.getByLabelText('Name'), 'mum');
    expect(screen.getByText('Already added (IQD). Their account is closed. Save reopens it and picks them.')).toBeTruthy();
  });

  test('someone renamed to "lent to Ali" is still listed and not added twice', async () => {
    const { repo } = await mount({ mode: 'loan' }, {
      more: async (s, repo) => void (await s.updateCategory((await cat(repo, 'Lent to Ali')).id, { name: 'lent to Ali' })),
    });
    expect(button('Ali')).toBeTruthy();
    const before = (await repo.list('categories')).length;
    await addPerson('Ali');
    expect(await screen.findByRole('button', { name: 'Ali', selected: true })).toBeTruthy();
    expect(await repo.list('categories')).toHaveLength(before);
  });
});
