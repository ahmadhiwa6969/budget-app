import React from 'react';
import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react-native';
import type { Repository } from '../../src/data/repository';
import { today } from '../../src/data/serviceUtils';
import type { Services } from '../../src/data/services';
import { monthLabel } from '../../src/domain/forecast';
import { addMonths } from '../../src/domain/reports';
import type { Category, CategoryGroup } from '../../src/domain/types';
import { RegisterScreen } from '../../src/features/accounts/RegisterScreen';
import { DataProvider, useDataReady, useRepo, useServices } from '../../src/features/data';
import { WheresMyMoneySheet } from '../../src/features/reports/WheresMyMoneySheet';
import { SessionProvider } from '../../src/features/session';
import { testDeviceDb } from '../support/sessionFakes';

// No live rates in tests: only manual rates count.
jest.mock('../../src/platform/fx', () => ({ fetchLiveRates: jest.fn(async () => ({})) }));

jest.mock('expo-router', () => ({
  ...jest.requireActual('expo-router'),
  useRouter: () => ({ push: jest.fn(), navigate: jest.fn(), setParams: jest.fn() }),
}));

const M = today().slice(0, 7);
// Day 2: the first budget month counts toward the pace only when it starts by the 3rd.
const ago = (n: number) => `${addMonths(M, -n)}-02`;
const when = (n: number) => monthLabel(addMonths(M, n));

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
  return { services, repo, rerender: () => r.rerender(tree()) };
}

const category = async (repo: Repository, name: string) =>
  (await repo.list<Category>('categories')).find((c) => c.name === name)!;

/** setManualRate, then wait for the provider's rate cache to pick it up (its reload is queued first). */
async function manualRate(services: Services, repo: Repository, rateMilli: number) {
  await services.setManualRate('USD', rateMilli);
  await repo.list('rates');
}

type Ids = Record<string, string>;

/** Cash 1,000,000; "Ali loan" 300,000 with payments of 20,000 and 40,000 from Loan payments ⇒ owes 240,000. */
async function seedLoan(s: Services, repo: Repository, ids: Ids) {
  const bills = (await repo.list<CategoryGroup>('category_groups')).find((g) => g.name === 'Bills')!;
  ids.loanPayments = (await s.createCategory({ groupId: bills.id, name: 'Loan payments' })).id;
  ids.cash = (await s.createAccount({ name: 'Cash', type: 'cash', currency: 'IQD', startingBalance: 1_000_000 })).id;
  ids.ali = (await s.createAccount({ name: 'Ali loan', type: 'liability', currency: 'IQD', startingBalance: 300_000 })).id;
  await s.addTransfer({ fromAccountId: ids.cash, toAccountId: ids.ali, amount: 20_000, date: ago(2), categoryId: ids.loanPayments });
  await s.addTransfer({ fromAccountId: ids.cash, toAccountId: ids.ali, amount: 40_000, date: ago(1), categoryId: ids.loanPayments });
}

const press = (scope: ReturnType<typeof within>, ...keys: string[]) =>
  keys.reduce<Promise<unknown>>(
    (p, k) => p.then(() => fireEvent.press(within(scope.getByTestId('keypad')).getByText(k))),
    Promise.resolve(),
  );
const deleteDigits = async (sheet: ReturnType<typeof within>, n: number) => {
  for (let i = 0; i < n; i++) await fireEvent.press(sheet.getByRole('button', { name: 'Delete digit' }));
};
const planButton = (sheet: ReturnType<typeof within>) => sheet.getByRole('button', { name: 'Make it a plan' });
const disabled = (el: { props: { accessibilityState?: { disabled?: boolean } } }) => !!el.props.accessibilityState?.disabled;

async function openPlanner() {
  await fireEvent.press(await screen.findByRole('button', { name: 'Payoff plan' }));
  return within(await screen.findByTestId('payoff-sheet'));
}

describe('payoff planner', () => {
  test('register: Payoff plan only on I owe accounts; starts at the average payment', async () => {
    const ids: Ids = {};
    const view = { id: '' };
    const { rerender } = await mount(
      async (s, repo) => {
        await seedLoan(s, repo, ids);
        view.id = ids.cash;
      },
      () => <RegisterScreen id={view.id} />,
    );
    await screen.findByRole('header', { name: 'Cash' });
    expect(screen.queryByRole('button', { name: 'Payoff plan' })).toBeNull();

    view.id = ids.ali;
    await rerender();
    await screen.findByRole('header', { name: 'Ali loan' });
    const sheet = await openPlanner();
    expect(sheet.getByRole('header', { name: 'Pay off Ali loan' })).toBeTruthy();
    expect(sheet.getByTestId('payoff-owed')).toHaveTextContent('You owe IQD 240,000');
    expect(sheet.queryByTestId('payoff-owed-iqd')).toBeNull();
    expect(sheet.getByTestId('payoff-entry')).toHaveTextContent('IQD 30,000');
    expect(sheet.getByTestId('payoff-result')).toHaveTextContent(`Paid off in 8 months — ${when(8)}`);
    expect(sheet.getByTestId('payoff-total')).toHaveTextContent('Total paid: IQD 240,000');
    expect(sheet.queryByTestId('payoff-interest')).toBeNull();
    expect(sheet.getByTestId('payoff-faster')).toHaveTextContent(`+25% (IQD 37,500): 7 months — ${when(7)}`);
    expect(sheet.getByRole('button', { name: 'Pay from category, Loan payments' })).toBeTruthy();
    // I3: the interest field has a visible label and a hint; results are announced.
    expect(sheet.getByText('Interest (optional)')).toBeTruthy();
    expect(sheet.getByText('Most personal debts have none.')).toBeTruthy();
    expect(sheet.getByTestId('payoff-results').props.accessibilityLiveRegion).toBe('polite');
    // I5: everything above the keypad scrolls.
    expect(sheet.getByTestId('payoff-scroll')).toBeTruthy();
    // No existing target on Loan payments: nothing is replaced.
    expect(sheet.queryByTestId('payoff-replaces')).toBeNull();
  });

  test('register: Payoff plan is a labelled chip next to Reconcile', async () => {
    const ids: Ids = {};
    await mount((s, repo) => seedLoan(s, repo, ids), () => <RegisterScreen id={ids.ali} />);
    await screen.findByRole('header', { name: 'Ali loan' });
    expect(screen.getAllByRole('button', { name: 'Payoff plan' })).toHaveLength(1);
    expect(screen.getByText('Payoff plan')).toBeTruthy();
    expect(screen.getByText('Reconcile')).toBeTruthy();
  });

  test('results update as you type: payment, interest, junk interest, payment that does not cover', async () => {
    const ids: Ids = {};
    await mount((s, repo) => seedLoan(s, repo, ids), () => <RegisterScreen id={ids.ali} />);
    const sheet = await openPlanner();

    await deleteDigits(sheet, 5);
    expect(sheet.getByTestId('payoff-entry')).toHaveTextContent('IQD 0');
    expect(sheet.queryByTestId('payoff-result')).toBeNull();
    expect(disabled(planButton(sheet))).toBe(true);

    await press(sheet, '5', '0', '000');
    expect(sheet.getByTestId('payoff-entry')).toHaveTextContent('IQD 50,000');
    expect(sheet.getByTestId('payoff-result')).toHaveTextContent(`Paid off in 5 months — ${when(5)}`);
    expect(sheet.getByTestId('payoff-faster')).toHaveTextContent(`+25% (IQD 62,500): 4 months — ${when(4)}`);

    await fireEvent.changeText(sheet.getByLabelText('Interest, % a year'), '12');
    expect(sheet.getByTestId('payoff-result')).toHaveTextContent(`Paid off in 5 months — ${when(5)}`);
    expect(sheet.getByTestId('payoff-total')).toHaveTextContent('Total paid: IQD 247,192');
    expect(sheet.getByTestId('payoff-interest')).toHaveTextContent('Interest: IQD 7,192');
    expect(sheet.getByTestId('payoff-faster')).toHaveTextContent(`+25% (IQD 62,500): 4 months — ${when(4)}`);

    await fireEvent.changeText(sheet.getByLabelText('Interest, % a year'), '12.55');
    expect(sheet.getByTestId('payoff-interest-error')).toHaveTextContent('Enter a rate from 0 to 100.');
    expect(sheet.queryByTestId('payoff-result')).toBeNull();
    expect(disabled(planButton(sheet))).toBe(true);

    await fireEvent.changeText(sheet.getByLabelText('Interest, % a year'), '100');
    await deleteDigits(sheet, 5);
    await press(sheet, '2', '0', '000');
    expect(sheet.queryByTestId('payoff-interest-error')).toBeNull();
    expect(sheet.getByTestId('payoff-result')).toHaveTextContent(
      "This payment doesn't cover the interest — the debt would grow.",
    );
    expect(sheet.queryByTestId('payoff-total')).toBeNull();
    expect(sheet.getByTestId('payoff-faster')).toHaveTextContent(`+25% (IQD 25,000): 21 months — ${when(21)}`);
    expect(disabled(planButton(sheet))).toBe(true); // a plan that never pays off can't be saved

    await deleteDigits(sheet, 5);
    await press(sheet, '1', '0', '000');
    expect(sheet.getByTestId('payoff-result')).toHaveTextContent(
      "This payment doesn't cover the interest — the debt would grow.",
    );
    expect(sheet.getByTestId('payoff-faster')).toHaveTextContent("+25% (IQD 12,500): still doesn't cover the interest");
    expect(disabled(planButton(sheet))).toBe(true);
  });

  test('Make it a plan writes a monthly target on the last payment category and says so', async () => {
    const ids: Ids = {};
    const { repo } = await mount((s, repo) => seedLoan(s, repo, ids), () => <RegisterScreen id={ids.ali} />);
    const sheet = await openPlanner();
    await fireEvent.press(planButton(sheet));
    expect(await screen.findByText('Plan saved: IQD 30,000 every month for Ali loan')).toBeTruthy();
    expect((await category(repo, 'Loan payments')).target).toEqual({ type: 'monthly', amount: 30_000 });
    expect(screen.queryByTestId('payoff-sheet')).toBeNull();
  });

  test('no payments yet: empty, disabled until typed, then the picker chooses the category and replaces its target', async () => {
    const ids: Ids = {};
    const { repo } = await mount(
      async (s, repo) => {
        ids.sara = (await s.createAccount({ name: 'Sara', type: 'liability', currency: 'IQD', startingBalance: 100_000 })).id;
        await s.updateCategory((await category(repo, 'Rent')).id, { target: { type: 'refill', amount: 5_000 } });
      },
      () => <RegisterScreen id={ids.sara} />,
    );
    const sheet = await openPlanner();
    expect(sheet.getByTestId('payoff-entry')).toHaveTextContent('IQD 0');
    expect(disabled(planButton(sheet))).toBe(true);
    expect(sheet.getByRole('button', { name: 'Pay from category, Choose' })).toBeTruthy();
    expect(sheet.queryByTestId('payoff-replaces')).toBeNull();

    await press(sheet, '2', '5', '000');
    expect(sheet.getByTestId('payoff-result')).toHaveTextContent(`Paid off in 4 months — ${when(4)}`);
    await fireEvent.press(planButton(sheet));
    const picker = within(await screen.findByTestId('category-picker'));
    await fireEvent.press(picker.getByRole('button', { name: 'Bills' }));
    await fireEvent.press(picker.getByRole('button', { name: 'Rent' }));
    expect(await screen.findByText('Plan saved: IQD 25,000 every month for Sara (replaced Refill up to IQD 5,000)')).toBeTruthy();
    expect((await category(repo, 'Rent')).target).toEqual({ type: 'monthly', amount: 25_000 });
  });

  test('a category with a different target says it will be replaced, and the notice says what was replaced', async () => {
    const ids: Ids = {};
    const { repo } = await mount(
      async (s, repo) => {
        await seedLoan(s, repo, ids);
        await s.updateCategory(ids.loanPayments, { target: { type: 'monthly', amount: 400_000 } });
      },
      () => <RegisterScreen id={ids.ali} />,
    );
    const sheet = await openPlanner();
    expect(sheet.getByTestId('payoff-replaces')).toHaveTextContent('Replaces its target: IQD 400,000 every month');
    // A payment equal to the target replaces nothing.
    await deleteDigits(sheet, 5);
    await press(sheet, '4', '0', '0', '000');
    expect(sheet.queryByTestId('payoff-replaces')).toBeNull();
    await deleteDigits(sheet, 6);
    await press(sheet, '3', '0', '000');
    await fireEvent.press(planButton(sheet));
    expect(await screen.findByText('Plan saved: IQD 30,000 every month for Ali loan (replaced IQD 400,000 every month)')).toBeTruthy();
    expect((await category(repo, 'Loan payments')).target).toEqual({ type: 'monthly', amount: 30_000 });
  });

  test('USD debt with no rate says why it cannot be a plan', async () => {
    const ids: Ids = {};
    await mount(
      async (s, repo) => {
        await manualRate(s, repo, 1_310_000);
        ids.usd = (await s.createAccount({ name: 'Dollar loan', type: 'liability', currency: 'USD', startingBalance: 42_000 })).id;
        for (const r of await repo.list<{ id: string }>('rates')) await repo.softDelete('rates', r.id);
        await repo.list('rates');
      },
      () => <RegisterScreen id={ids.usd} />,
    );
    const sheet = await openPlanner();
    expect(sheet.queryByTestId('payoff-owed-iqd')).toBeNull(); // no rate: no IQD value
    expect(sheet.queryByText('Add a USD rate to make it a plan.')).toBeNull();
    await press(sheet, '1', '0', '0');
    expect(sheet.getByTestId('payoff-result')).toHaveTextContent(`Paid off in 5 months — ${when(5)}`);
    expect(sheet.getByText('Add a USD rate to make it a plan.')).toBeTruthy();
    expect(disabled(planButton(sheet))).toBe(true);
  });

  test('interest: comma decimal and a dot while typing', async () => {
    const ids: Ids = {};
    await mount((s, repo) => seedLoan(s, repo, ids), () => <RegisterScreen id={ids.ali} />);
    const sheet = await openPlanner();
    await fireEvent.changeText(sheet.getByLabelText('Interest, % a year'), '12.');
    expect(sheet.queryByTestId('payoff-interest-error')).toBeNull();
    expect(sheet.getByTestId('payoff-result')).toBeTruthy();
    await fireEvent.changeText(sheet.getByLabelText('Interest, % a year'), '12,0');
    expect(sheet.queryByTestId('payoff-interest-error')).toBeNull();
    expect(sheet.getByTestId('payoff-interest')).toBeTruthy();
  });

  test('a debt at zero says Nothing owed', async () => {
    const ids: Ids = {};
    await mount(
      async (s) => {
        ids.done = (await s.createAccount({ name: 'Done', type: 'liability', currency: 'IQD', startingBalance: 0 })).id;
      },
      () => <RegisterScreen id={ids.done} />,
    );
    const sheet = await openPlanner();
    expect(sheet.getByText('Nothing owed on Done.')).toBeTruthy();
    expect(sheet.queryByTestId('keypad')).toBeNull();
    expect(sheet.queryByRole('button', { name: 'Make it a plan' })).toBeNull();
  });

  test('USD debt: IQD equivalent and the plan in IQD', async () => {
    const ids: Ids = {};
    const { repo } = await mount(
      async (s, repo) => {
        await manualRate(s, repo, 1_310_000);
        ids.usd = (await s.createAccount({ name: 'Dollar loan', type: 'liability', currency: 'USD', startingBalance: 42_000 })).id;
      },
      () => <RegisterScreen id={ids.usd} />,
    );
    const sheet = await openPlanner();
    expect(sheet.getByTestId('payoff-owed')).toHaveTextContent('You owe $420.00');
    expect(sheet.getByTestId('payoff-owed-iqd')).toHaveTextContent('IQD 550,200');
    await press(sheet, '1', '0', '0');
    expect(sheet.getByTestId('payoff-entry')).toHaveTextContent('$100.00');
    expect(sheet.getByTestId('payoff-result')).toHaveTextContent(`Paid off in 5 months — ${when(5)}`);
    await fireEvent.press(planButton(sheet));
    const picker = within(await screen.findByTestId('category-picker'));
    await fireEvent.press(picker.getByRole('button', { name: 'Bills' }));
    await fireEvent.press(picker.getByRole('button', { name: 'Rent' }));
    expect(await screen.findByText('Plan saved: IQD 131,000 every month for Dollar loan')).toBeTruthy();
    expect((await category(repo, 'Rent')).target).toEqual({ type: 'monthly', amount: 131_000 });
  });

  test("Where's my money: You owe opens the planner for the one debt and shows the notice", async () => {
    const ids: Ids = {};
    await mount((s, repo) => seedLoan(s, repo, ids), () => <WheresMyMoneySheet month={M} onClose={jest.fn()} />);
    const youOwe = await screen.findByRole('button', { name: 'You owe, 240,000' });
    expect(youOwe.props.accessibilityHint).toBe('Opens the payoff planner');
    expect(within(youOwe).getByText('Plan payoff ›')).toBeTruthy();
    await fireEvent.press(youOwe);
    const sheet = within(await screen.findByTestId('payoff-sheet'));
    expect(sheet.getByRole('header', { name: 'Pay off Ali loan' })).toBeTruthy();
    await fireEvent.press(planButton(sheet));
    expect(await screen.findByTestId('wmm-notice')).toHaveTextContent('Plan saved: IQD 30,000 every month for Ali loan');
    expect(screen.queryByTestId('payoff-sheet')).toBeNull();
  });

  test("Where's my money: two debts ask which", async () => {
    const ids: Ids = {};
    await mount(
      async (s, repo) => {
        await seedLoan(s, repo, ids);
        await s.createAccount({ name: 'Sara', type: 'liability', currency: 'IQD', startingBalance: 100_000 });
      },
      () => <WheresMyMoneySheet month={M} onClose={jest.fn()} />,
    );
    await fireEvent.press(await screen.findByRole('button', { name: 'You owe, 340,000' }));
    const chooser = within(await screen.findByTestId('debt-chooser'));
    expect(chooser.getByRole('header', { name: 'Which debt?' })).toBeTruthy();
    expect(chooser.getByRole('button', { name: 'Ali loan, IQD 240,000' })).toBeTruthy();
    await fireEvent.press(chooser.getByRole('button', { name: 'Sara, IQD 100,000' }));
    const sheet = within(await screen.findByTestId('payoff-sheet'));
    expect(sheet.getByRole('header', { name: 'Pay off Sara' })).toBeTruthy();
  });

  test("Where's my money: no debts leaves You owe as text", async () => {
    await mount(
      async (s) => {
        await s.createAccount({ name: 'Cash', type: 'cash', currency: 'IQD', startingBalance: 100_000 });
      },
      () => <WheresMyMoneySheet month={M} onClose={jest.fn()} />,
    );
    expect(await screen.findByText('You owe')).toBeTruthy();
    expect(screen.queryByRole('button', { name: /^You owe/ })).toBeNull();
    expect(screen.queryByText('Plan payoff ›')).toBeNull();
  });
});
