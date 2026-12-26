import React from 'react';
import { StyleSheet } from 'react-native';
import { act, fireEvent, render, renderHook, screen, waitFor } from '@testing-library/react-native';
import { AgeOfMoneyCard } from '../../../src/features/reports/AgeOfMoneyCard';
import { IncomeSpendingCard } from '../../../src/features/reports/IncomeSpendingCard';
import { ForecastCard } from '../../../src/features/reports/ForecastCard';
import { NetWorthCard } from '../../../src/features/reports/NetWorthCard';
import { PayeeCard } from '../../../src/features/reports/PayeeCard';
import { SpendingCard } from '../../../src/features/reports/SpendingCard';
import { FORECAST_HORIZON_KEY, useForecastHorizon } from '../../../src/features/reports/useForecastHorizon';
import { REPORTS_PERIOD_KEY, useReportPeriod } from '../../../src/features/reports/useReportPeriod';
import { TipStoreProvider, type TipStore } from '../../../src/ui/components/TipStore';
import { theme } from '../../../src/ui/theme';
import type { Payee, ScheduledTransaction } from '../../../src/domain/types';
import { today } from '../../../src/data/serviceUtils';
import type { ReportInput } from '../../../src/domain/reports';
import type { Target } from '../../../src/domain/types';
import { A, base, F, P, tx } from '../../support/reportFixtures';

const mockPush = jest.fn();
jest.mock('expo-router', () => ({
  ...jest.requireActual('expo-router'),
  useRouter: () => ({ push: mockPush, back: jest.fn(), navigate: jest.fn(), replace: jest.fn() }),
}));

const style = (id: string) => StyleSheet.flatten(screen.getByTestId(id).props.style);

test('IncomeSpendingCard: 6 months, bars scaled to the biggest value, Saved summary', async () => {
  await render(<IncomeSpendingCard input={F} month="2026-12" />);
  expect(style('ivs-income-2026-11')).toMatchObject({ height: 96, backgroundColor: theme.color.accent });
  expect(style('ivs-spending-2026-12')).toMatchObject({ height: 25, backgroundColor: theme.color.barNeutral }); // 520,000/2,000,000×96 = 24.96
  expect(style('ivs-income-2026-07').height).toBe(0);
  expect(screen.getByText('Jul')).toBeTruthy();
  expect(screen.getByText('Dec')).toBeTruthy();
  expect(screen.getByText('1,065,500')).toBeTruthy();
  expect(screen.getByText('435,000')).toBeTruthy();
  expect(screen.getByText('Saved')).toBeTruthy();
  expect(screen.getByText('630,500')).toBeTruthy();
});

test('IncomeSpendingCard has a legend and labels each month for screen readers', async () => {
  await render(<IncomeSpendingCard input={F} month="2026-12" />);
  expect(screen.getByText('Income')).toBeTruthy();
  expect(screen.getByText('Spending')).toBeTruthy();
  expect(screen.getByLabelText('Dec 2026: income 131,000, spending 520,000')).toBeTruthy();
});

test('NetWorthCard draws a negative month in overFg', async () => {
  const bigLoan = {
    ...F,
    transactions: [...F.transactions, tx({ account: 'loan', cat: null, date: '2026-10-01', iqd: -2_000_000, kind: 'adjustment' })],
  };
  const onOpen = jest.fn();
  await render(<NetWorthCard input={bigLoan} month="2026-12" onOpen={onOpen} />);
  expect(screen.getByTestId('net-worth')).toHaveTextContent('IQD −1,139,000');
  expect(style('nw-bar-2026-10')).toMatchObject({ height: 64, backgroundColor: theme.color.overFg });
  expect(style('nw-bar-2026-11').height).toBe(27); // 850/2000×64 = 27.2
  expect(screen.getByText('See where it is ›')).toBeTruthy();
  expect(screen.getByLabelText('Net worth by month, from 0 in Jan 2026 to −1,139,000 in Dec 2026')).toBeTruthy();
  await fireEvent.press(screen.getByRole('button', { name: 'Net worth, −1,139,000' }));
  expect(onOpen).toHaveBeenCalled();
});

test('AgeOfMoneyCard shows days or not enough history', async () => {
  await render(<AgeOfMoneyCard input={A} today="2026-12-12" />);
  expect(screen.getByText('19 days')).toBeTruthy();
  expect(screen.getByText('How long money sits before you spend it. Higher is calmer.')).toBeTruthy();
  await render(<AgeOfMoneyCard input={F} today="2026-12-12" />);
  expect(screen.getByText('Not enough history yet')).toBeTruthy();
});

test('SpendingCard: group rows show a tap cue; category rows are not buttons', async () => {
  await render(<SpendingCard input={F} period="this_month" />);
  const groups = screen.getAllByRole('button', { name: /%$/ });
  expect(groups.length).toBeGreaterThan(0);
  for (const g of groups) expect(g.props.accessibilityHint).toBe('Shows its categories');
  expect(screen.getAllByText('›').length).toBe(groups.length);
  await fireEvent.press(groups[0]);
  const label = screen.getAllByLabelText(/^[^,]+, [\d,]+$/)[0].props.accessibilityLabel as string;
  expect(screen.queryByRole('button', { name: label })).toBeNull();
});

test('SpendingCard: the share has room for "100%" with large text', async () => {
  await render(<SpendingCard input={F} period="this_month" />);
  const style = StyleSheet.flatten(screen.getAllByText(/%$/)[0].props.style);
  expect(style.width).toBeUndefined();
  expect(style.minWidth).toBe(40);
});

test('a period tapped before the store loads is not overwritten by the stored one', async () => {
  let resolve: (v: string | null) => void = () => {};
  const store: TipStore = { get: () => new Promise((r) => (resolve = r)), set: jest.fn(async () => {}) };
  const { result } = await renderHook(() => useReportPeriod(), {
    wrapper: ({ children }) => <TipStoreProvider store={store}>{children}</TipStoreProvider>,
  });
  await act(async () => result.current.setPeriod('3m'));
  await act(async () => resolve('12m'));
  expect(result.current.period).toBe('3m');
  expect(store.set).toHaveBeenCalledWith(REPORTS_PERIOD_KEY, '3m');
});

const withTarget = (x: ReportInput, categoryId: string, target: Target): ReportInput => ({
  ...x,
  categories: x.categories.map((c) => (c.id === categoryId ? { ...c, target } : c)),
});

test('ForecastCard: 6 months from the last 3 months', async () => {
  await render(<ForecastCard schedules={[]} today="2026-12-15" input={P} month="2026-12" horizon={6} onHorizon={jest.fn()} />);
  expect(screen.getByTestId('forecast-end')).toHaveTextContent('In 6 months: IQD 5,980,000');
  expect(style('fc-bar-2027-01')).toMatchObject({ height: 28, backgroundColor: theme.color.accent }); // 2,630,000/5,980,000×64 = 28.1
  expect(style('fc-bar-2027-06').height).toBe(64);
  expect(screen.getByText('1,100,000')).toBeTruthy();
  expect(screen.getByText('430,000')).toBeTruthy();
  expect(screen.getByTestId('forecast-basis')).toHaveTextContent('based on your last 3 months');
  expect(screen.getByTestId('forecast-pace')).toHaveTextContent('+670,000 a month');
  expect(screen.getByTestId('forecast-net-worth')).toHaveTextContent('5,250,000');
  expect(screen.getByTestId('forecast-debts')).toHaveTextContent('Debts paid off by July 2029');
  expect(screen.queryByTestId('forecast-runout')).toBeNull();
  expect(screen.getByText("A simple projection from your recent months. It doesn't know about one-off costs yet.")).toBeTruthy();
  // Each bar is labelled for screen readers, with a short month name under it.
  expect(screen.getByLabelText('January 2027: IQD 2,630,000')).toBeTruthy();
  expect(screen.getByLabelText('June 2027: IQD 5,980,000')).toBeTruthy();
  expect(['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun'].map((m) => screen.getAllByText(m).length)).toEqual([1, 1, 1, 1, 1, 1]);
});

test('ForecastCard: 12 months label every other month; a negative bar says minus', async () => {
  await render(<ForecastCard schedules={[]} today="2026-12-15" input={withTarget(P, 'rent', { type: 'monthly', amount: 1_500_000 })} month="2026-12" horizon={12} onHorizon={jest.fn()} />);
  expect(screen.getByText('Jan')).toBeTruthy();
  expect(screen.queryByText('Feb')).toBeNull();
  expect(screen.getByText('Mar')).toBeTruthy();
  expect(screen.getByText('Nov')).toBeTruthy();
  expect(screen.queryByText('Dec')).toBeNull();
  expect(screen.getByLabelText('May 2027: IQD −40,000')).toBeTruthy();
  expect(screen.getByLabelText('December 2027: IQD −2,840,000')).toBeTruthy();
});

test('ForecastCard: targets above history, red bars and the run-out month', async () => {
  await render(<ForecastCard schedules={[]} today="2026-12-15" input={withTarget(P, 'rent', { type: 'monthly', amount: 1_500_000 })} month="2026-12" horizon={6} onHorizon={jest.fn()} />);
  expect(screen.getByTestId('forecast-basis')).toHaveTextContent('based on your targets');
  expect(screen.getByTestId('forecast-pace')).toHaveTextContent('−400,000 a month');
  expect(screen.getByTestId('forecast-runout')).toHaveTextContent('At this pace your wallets run out in May 2027.');
  expect(style('fc-bar-2027-05')).toMatchObject({ height: 2, backgroundColor: theme.color.overFg }); // 40,000/1,560,000×64 = 1.6
  expect(screen.queryByTestId('forecast-debts')).toBeNull();
});

test('ForecastCard: horizon chips call back; a young budget says last month; no history says so', async () => {
  const onHorizon = jest.fn();
  await render(<ForecastCard schedules={[]} today="2026-12-15" input={P} month="2026-12" horizon={3} onHorizon={onHorizon} />);
  expect(screen.getByTestId('forecast-end')).toHaveTextContent('In 3 months: IQD 3,970,000');
  expect(screen.getByRole('button', { name: 'Forecast 3 months', selected: true })).toBeTruthy();
  await fireEvent.press(screen.getByRole('button', { name: 'Forecast 12 months' }));
  expect(onHorizon).toHaveBeenCalledWith(12);
  const young = { ...P, transactions: P.transactions.filter((t) => t.date >= '2026-11' || t.accountId === 'loan') };
  await render(<ForecastCard schedules={[]} today="2026-12-15" input={young} month="2026-12" horizon={6} onHorizon={jest.fn()} />);
  expect(screen.getByTestId('forecast-basis')).toHaveTextContent('based on your last month');
  await render(<ForecastCard schedules={[]} today="2026-12-15" input={{ ...P, transactions: [] }} month="2026-12" horizon={6} onHorizon={jest.fn()} />);
  expect(screen.getByText('Forecast needs one full month of history.')).toBeTruthy();
  expect(screen.queryByTestId('forecast-end')).toBeNull();
});

test('ForecastCard: a debt with no payments gets the no-payments line', async () => {
  const unpaid = { ...P, transactions: P.transactions.filter((t) => t.kind !== 'transfer') };
  await render(<ForecastCard schedules={[]} today="2026-12-15" input={unpaid} month="2026-12" horizon={6} onHorizon={jest.fn()} />);
  expect(screen.getByTestId('forecast-pace').props.children).toMatch(/^\+/);
  expect(screen.getByTestId('forecast-debts')).toHaveTextContent('Some debts have no payments yet.');
});

describe('useForecastHorizon', () => {
  const setup = async (get: TipStore['get']) => {
    const store: TipStore = { get, set: jest.fn(async () => {}) };
    const hook = await renderHook(() => useForecastHorizon(), {
      wrapper: ({ children }) => <TipStoreProvider store={store}>{children}</TipStoreProvider>,
    });
    return { store, ...hook };
  };

  test('key, default 6, stored 12 wins, junk falls back', async () => {
    expect(FORECAST_HORIZON_KEY).toBe('reports.forecastHorizon');
    const a = await setup(async () => null);
    expect(a.result.current.horizon).toBe(6);
    const b = await setup(async () => '12');
    expect(await waitFor(() => expect(b.result.current.horizon).toBe(12))).toBeUndefined();
    const c = await setup(async () => 'x');
    expect(c.result.current.horizon).toBe(6);
  });

  test('a tap before load is kept', async () => {
    let resolve: (v: string | null) => void = () => {};
    const { result, store } = await setup(() => new Promise((r) => (resolve = r)));
    await act(async () => result.current.setHorizon(3));
    await act(async () => resolve('12'));
    expect(result.current.horizon).toBe(3);
    expect(store.set).toHaveBeenCalledWith(FORECAST_HORIZON_KEY, '3');
  });
});

test('ForecastCard: basis line reads "based on your last 3 months + your scheduled items" when scheduled', async () => {
  const rent: ScheduledTransaction = {
    id: 'sch1', budgetId: 'b', updatedAt: '2026-01-01T00:00:00.000Z', deleted: false, accountId: 'cash', transferAccountId: null,
    categoryId: 'rent', payeeId: null, name: 'Rent', amount: -400_000, rule: { freq: 'month', every: 1 }, anchorDay: 1,
    startDate: '2027-01-01', endDate: null, maxCount: null, enteredCount: 0, nextDate: '2027-01-01', remind: true,
  };
  await render(<ForecastCard schedules={[rent]} today="2026-12-15" input={P} month="2026-12" horizon={6} onHorizon={jest.fn()} />);
  expect(screen.getByTestId('forecast-basis')).toHaveTextContent('based on your last 3 months + your scheduled items');
  await render(<ForecastCard schedules={[{ ...rent, nextDate: null }]} today="2026-12-15" input={P} month="2026-12" horizon={6} onHorizon={jest.fn()} />);
  expect(screen.getByTestId('forecast-basis')).toHaveTextContent(/^based on your last 3 months$/);
});

describe('PayeeCard', () => {
  const month = today().slice(0, 7);
  const payees: Payee[] = [
    { ...base, id: 'p1', name: 'Hiwa Market', defaultCategoryId: null },
    { ...base, id: 'p2', name: 'مطعم الأصدقاء', defaultCategoryId: null },
  ];
  const input: ReportInput = {
    ...F,
    transactions: [
      tx({ account: 'cash', cat: 'groceries', date: `${month}-01`, iqd: -25_000, payee: 'p1' }),
      tx({ account: 'cash', cat: 'groceries', date: `${month}-02`, iqd: 5_000, payee: 'p1' }),
      tx({ account: 'cash', cat: 'eatingOut', date: `${month}-03`, iqd: -16_375, payee: 'p2' }),
      tx({ account: 'cash', cat: 'rent', date: `${month}-04`, iqd: -430_000 }),
    ],
  };
  const lastDay = `${month}-${String(new Date(Number(month.slice(0, 4)), Number(month.slice(5, 7)), 0).getDate()).padStart(2, '0')}`;

  test('PayeeCard lists top payees and opens Search for a payee and period', async () => {
    await render(<PayeeCard input={input} payees={payees} period="this_month" />);
    expect(screen.getByTestId('payee-card')).toHaveTextContent(/^Spending by payee/);
    expect(screen.getByRole('button', { name: 'مطعم الأصدقاء, IQD 16,375' })).toBeTruthy();
    await fireEvent.press(screen.getByRole('button', { name: 'Hiwa Market, IQD 20,000' }));
    expect(mockPush).toHaveBeenCalledWith({ pathname: '/search', params: { payee: 'p1', from: `${month}-01`, to: lastDay } });
    expect(screen.getByText('Without a payee: IQD 430,000')).toBeTruthy();
    expect(screen.getByText('Tap a payee to see its transactions')).toBeTruthy();
  });

  test('PayeeCard empty state', async () => {
    await render(<PayeeCard input={{ ...F, transactions: [] }} payees={payees} period="this_month" />);
    expect(screen.getByText('No spending in this period.')).toBeTruthy();
    expect(screen.queryByText(/Without a payee/)).toBeNull();
    expect(screen.queryByText('Tap a payee to see its transactions')).toBeNull();
  });
});
