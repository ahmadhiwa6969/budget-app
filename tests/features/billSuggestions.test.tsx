import React from 'react';
import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react-native';
import type { Repository } from '../../src/data/repository';
import { today } from '../../src/data/serviceUtils';
import type { Services } from '../../src/data/services';
import type { BillSuggestion } from '../../src/domain/bills';
import { shiftDays } from '../../src/domain/schedule';
import type { BudgetSetting, Category, Payee, Transaction } from '../../src/domain/types';
import { DataProvider, useDataReady, useRepo, useServices } from '../../src/features/data';
import { billLine } from '../../src/features/plan/BillSuggestions';
import { PlanScreen } from '../../src/features/plan/PlanScreen';
import { SessionProvider } from '../../src/features/session';
import { dateLabel } from '../../src/features/transactions/format';
import { testDeviceDb } from '../support/sessionFakes';

const mockPush = jest.fn();
jest.mock('expo-router', () => ({
  ...jest.requireActual('expo-router'),
  useFocusEffect: (cb: () => void) => jest.requireActual('react').useEffect(() => cb(), [cb]),
  useRouter: () => ({ push: mockPush }),
}));

const T = today();

type Out = { services?: Services; repo?: Repository };
function Probe({ out }: { out: Out }) {
  return useDataReady() ? <Inner out={out} /> : null;
}
function Inner({ out }: { out: Out }) {
  out.services = useServices();
  out.repo = useRepo();
  return <PlanScreen />;
}

/** Real SQLite repo and services, with one weekly −amount expense per payee on T−14, T−7 and T. */
async function mount(payees: string[] = ['Earthlink'], amount = -35_000) {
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
  await act(async () => {
    await services.seedBudget('Home', ['Internet']);
    const categoryId = (await repo.list<Category>('categories')).find((c) => c.name === 'Internet')!.id;
    const cash = await services.createAccount({ name: 'Cash', type: 'cash', currency: 'IQD', startingBalance: 0 });
    for (const payeeName of payees)
      for (const date of [shiftDays(T, -14), shiftDays(T, -7), T])
        await services.addTransaction({ accountId: cash.id, date, amount, payeeName, categoryId });
  });
  await screen.findByTestId('bill-suggestions');
  return { services, repo };
}

const press = (name: string) => fireEvent.press(screen.getByRole('button', { name }));

describe('bill suggestions on Plan', () => {
  beforeEach(() => mockPush.mockClear());

  test('shows a weekly suggestion with amount, rhythm and next date', async () => {
    await mount();
    const card = within(screen.getByTestId('bill-suggestions'));
    const line = `IQD 35,000 · Every week · next ${dateLabel(shiftDays(T, 7))}`;
    expect(card.getByText('LOOKS LIKE A REGULAR BILL')).toBeTruthy();
    expect(card.getByText('Earthlink')).toBeTruthy();
    expect(card.getByText(line)).toBeTruthy();
    expect(card.getByLabelText(`Earthlink, ${line}`)).toBeTruthy();
  });

  test('Schedule it opens the newest row with Repeat preset', async () => {
    const { repo } = await mount();
    const newest = (await repo.list<Transaction>('transactions', { date: T })).find((t) => t.amount === -35_000)!;
    expect(within(screen.getByRole('button', { name: 'Schedule Earthlink' })).getByText('Schedule it')).toBeTruthy();
    await press('Schedule Earthlink');
    expect(mockPush).toHaveBeenCalledWith({ pathname: '/add', params: { id: newest.id, repeat: 'week' } });
  });

  test('Not a bill hides it and stores a synced dismissal', async () => {
    const { repo } = await mount();
    const [earthlink] = await repo.list<Payee>('payees', { name: 'Earthlink' });
    expect(within(screen.getByRole('button', { name: 'Not a bill: Earthlink' })).getByText('Not a bill')).toBeTruthy();
    await press('Not a bill: Earthlink');
    await waitFor(() => expect(screen.queryByTestId('bill-suggestions')).toBeNull());
    expect(await repo.list<BudgetSetting>('budget_settings')).toEqual([
      expect.objectContaining({ key: `bill-dismissed:week|IQD|p:${earthlink.id}`, value: '1' }),
    ]);
  });

  test('a failed dismissal keeps the row and shows the error', async () => {
    const { services } = await mount();
    const dismiss = jest.spyOn(services, 'dismissBill').mockRejectedValueOnce(new Error('disk full'));
    await press('Not a bill: Earthlink');
    expect(await screen.findByText('disk full')).toBeTruthy();
    expect(screen.getByRole('button', { name: 'Schedule Earthlink' })).toBeTruthy();
    dismiss.mockRestore();
  });

  test('at most 3 show; dismissing one brings the 4th', async () => {
    await mount(['A', 'B', 'C', 'D'], -1_000);
    await waitFor(() => expect(screen.getAllByRole('button', { name: /^Schedule / })).toHaveLength(3));
    expect(screen.queryByRole('button', { name: 'Schedule D' })).toBeNull();
    await press('Not a bill: A');
    await waitFor(() => expect(screen.getByRole('button', { name: 'Schedule D' })).toBeTruthy());
    expect(screen.queryByRole('button', { name: 'Schedule A' })).toBeNull();
  });

  test('a scheduled bill is no longer suggested', async () => {
    const { services, repo } = await mount();
    const newest = (await repo.list<Transaction>('transactions', { date: T })).find((t) => t.amount === -35_000)!;
    await act(async () => {
      await services.createSchedule({
        accountId: newest.accountId,
        amount: newest.amount,
        payeeName: 'Earthlink',
        rule: { freq: 'week', every: 1 },
        startDate: T,
        remind: true,
        firstTransactionId: newest.id,
      });
    });
    await waitFor(() => expect(screen.queryByTestId('bill-suggestions')).toBeNull());
  });
});

describe('billLine', () => {
  const usd: BillSuggestion = {
    id: 'month|USD|p:p1|t1',
    key: 'month|USD|p:p1',
    name: 'Netflix',
    payeeId: 'p1',
    currency: 'USD',
    accountId: 'a1',
    categoryId: null,
    rule: { freq: 'month', every: 1 },
    typicalAmount: 1_549,
    typicalIqd: 20_292,
    count: 3,
    latestTransactionId: 't1',
    latestDate: '2026-12-12',
    nextDate: '2027-01-12',
  };

  test('USD shows the IQD estimate', () => {
    expect(billLine(usd, '2026-12-21')).toBe('USD 15.49 (≈ IQD 20,292) · Every month · next 12 Jan 2027');
  });

  test('no estimate without a rate', () => {
    expect(billLine({ ...usd, typicalIqd: null }, '2026-12-21')).toBe('USD 15.49 · Every month · next 12 Jan 2027');
  });
});
