import React from 'react';
import { StyleSheet } from 'react-native';
import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react-native';
import type { Repository } from '../../../src/data/repository';
import { today } from '../../../src/data/serviceUtils';
import type { Services } from '../../../src/data/services';
import { defaultLook } from '../../../src/domain/categoryLooks';
import type { Category, CategoryGroup } from '../../../src/domain/types';
import { DataProvider, useDataReady, useRepo, useServices } from '../../../src/features/data';
import { SessionProvider } from '../../../src/features/session';
import { BarRow } from '../../../src/features/reports/BarRow';
import { ReportsScreen } from '../../../src/features/reports/ReportsScreen';
import { testDeviceDb } from '../../support/sessionFakes';

jest.mock('../../../src/platform/fx', () => ({ fetchLiveRates: jest.fn(async () => ({})) }));

const mockPush = jest.fn();
jest.mock('expo-router', () => ({
  ...jest.requireActual('expo-router'),
  useRouter: () => ({ push: mockPush }),
}));

type Out = { services?: Services; repo?: Repository; setShow?: (v: boolean) => void };
function Probe({ out }: { out: Out }) {
  return useDataReady() ? <Inner out={out} /> : null;
}
function Inner({ out }: { out: Out }) {
  out.services = useServices();
  out.repo = useRepo();
  const [show, setShow] = React.useState(true);
  out.setShow = setShow;
  return show ? <ReportsScreen /> : null;
}

/** Spending this month: Groceries 120,000, Eating out 30,000, Rent 400,000, Lent to Ali 50,000 (lending is not spending). */
async function mount() {
  const out: Out = {};
  await render(
    <SessionProvider client={null} deviceDb={testDeviceDb({ 'budget.id': 'b1' })}>
      <DataProvider>
        <Probe out={out} />
      </DataProvider>
    </SessionProvider>,
  );
  await waitFor(() => expect(out.services).toBeDefined());
  const { services, repo } = out as Required<Out>;
  const ids: Record<string, string> = {};
  await act(async () => {
    await services.seedBudget('Home', ['Groceries', 'Eating out', 'Rent']);
    const owed = (await repo.list<CategoryGroup>('category_groups')).find((g) => g.name === 'Money owed')!;
    await services.createCategory({ groupId: owed.id, name: 'Lent to Ali' });
    for (const c of await repo.list<Category>('categories')) ids[c.systemKey === 'rta' ? 'rta' : c.name] = c.id;
    const cash = await services.createAccount({ name: 'Cash', type: 'cash', currency: 'IQD', startingBalance: 1_000_000 });
    const date = today();
    for (const [name, amount] of [['Groceries', -120_000], ['Eating out', -30_000], ['Rent', -400_000], ['Lent to Ali', -50_000]] as const)
      await services.addTransaction({ accountId: cash.id, date, amount, categoryId: ids[name] });
    await services.addTransaction({ accountId: cash.id, date, amount: 200_000, categoryId: ids.rta });
  });
  return { services, repo, ids, setShow: out.setShow! };
}

describe('reports screen', () => {
  test('spending this month: groups biggest first with % of total, coloured by first category', async () => {
    const { repo } = await mount();
    expect(await screen.findByTestId('spending-total')).toHaveTextContent('IQD 550,000');
    const rows = screen.getAllByRole('button', { name: /^(Bills|Everyday), / });
    expect(rows.map((r) => r.props.accessibilityLabel)).toEqual(['Bills, 400,000, 73%', 'Everyday, 150,000, 27%']);
    const rent = (await repo.list<Category>('categories')).find((c) => c.name === 'Rent')!;
    expect(StyleSheet.flatten(within(screen.getByTestId(`spending-bar-${rent.groupId}`)).getByTestId('bar-fill').props.style))
      .toMatchObject({ width: '100%', backgroundColor: rent.color ?? defaultLook('Rent', 'Bills').color });
    expect(screen.queryByRole('button', { name: /^Money owed/ })).toBeNull(); // lending is not spending
    expect(screen.getByTestId('payee-card')).toHaveTextContent(/Without a payee: IQD 550,000/);
  });

  test('tapping a group shows its categories and All groups returns', async () => {
    await mount();
    await fireEvent.press(await screen.findByRole('button', { name: 'Everyday, 150,000, 27%' }));
    expect(screen.getByLabelText('Groceries, 120,000')).toBeTruthy();
    expect(screen.getByLabelText('Eating out, 30,000')).toBeTruthy();
    await fireEvent.press(screen.getByRole('button', { name: 'All groups' }));
    expect(screen.getByRole('button', { name: 'Bills, 400,000, 73%' })).toBeTruthy();
  });

  test('empty period shows No spending in this period. and the period is remembered', async () => {
    const { setShow } = await mount();
    await fireEvent.press(await screen.findByRole('button', { name: 'Last month' }));
    expect(await screen.findAllByText('No spending in this period.')).toHaveLength(2); // Spending and Spending by payee
    await act(async () => setShow(false));
    await act(async () => setShow(true));
    expect(await screen.findByRole('button', { name: 'Last month', selected: true })).toBeTruthy();
  });
});

describe('reports cards', () => {
  test('Monthly review opens /review', async () => {
    await mount();
    expect(screen.getByText('How a month went')).toBeTruthy();
    await fireEvent.press(screen.getByRole('button', { name: 'Monthly review' }));
    expect(mockPush).toHaveBeenCalledWith('/review');
  });

  test('net worth card shows wallets + people owe you − you owe and opens the sheet', async () => {
    await mount();
    expect(await screen.findByTestId('net-worth')).toHaveTextContent('IQD 650,000');
    await fireEvent.press(screen.getByRole('button', { name: 'Net worth, 650,000' }));
    const sheet = await screen.findByTestId('wheres-my-money');
    expect(within(sheet).getByTestId('wmm-net-worth')).toHaveTextContent('IQD 650,000');
  });

  test('income vs spending ignores the period selector and says Overspent', async () => {
    await mount();
    await fireEvent.press(await screen.findByRole('button', { name: '3 months' }));
    expect(screen.getByText('Overspent')).toBeTruthy();
    expect(screen.getByText('350,000')).toBeTruthy(); // 200,000 income − 550,000 spending, one active month
    expect(screen.getByText('Not enough history yet')).toBeTruthy();
  });

  test('forecast chips do not clash with the period chips and are remembered', async () => {
    const { setShow } = await mount();
    expect(await screen.findByText('Forecast needs one full month of history.')).toBeTruthy();
    expect(screen.getAllByRole('button', { name: '3 months' })).toHaveLength(1);
    expect(screen.getByRole('button', { name: 'Forecast 6 months', selected: true })).toBeTruthy();
    await fireEvent.press(screen.getByRole('button', { name: 'Forecast 12 months' }));
    await act(async () => setShow(false));
    await act(async () => setShow(true));
    expect(await screen.findByRole('button', { name: 'Forecast 12 months', selected: true })).toBeTruthy();
  });
});

describe('BarRow', () => {
  const width = () => StyleSheet.flatten(screen.getByTestId('bar-fill').props.style).width;
  test('renders a non-finite fraction as 0%', async () => {
    await render(<BarRow fraction={0 / 0} color="#000" />);
    expect(width()).toBe('0%');
  });
  test('clamps a fraction above 1 to 100%', async () => {
    await render(<BarRow fraction={1.7} color="#000" />);
    expect(width()).toBe('100%');
  });
});
