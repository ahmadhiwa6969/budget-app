import { Stack, router } from 'expo-router';
import { act, fireEvent, renderRouter, screen, waitFor } from 'expo-router/testing-library';
import React from 'react';
import { createSqliteRepository } from '../../src/data/sqliteRepository';
import { createServices } from '../../src/data/services';
import { today } from '../../src/data/serviceUtils';
import { monthLabel } from '../../src/domain/forecast';
import { addMonths } from '../../src/domain/reports';
import type { Category } from '../../src/domain/types';
import { DataProvider } from '../../src/features/data';
import { SessionProvider } from '../../src/features/session';
import { testDeviceDb } from '../support/sessionFakes';

let mockDims = { width: 390, height: 844, scale: 1, fontScale: 1 };
jest.mock('react-native/Libraries/Utilities/useWindowDimensions', () => ({
  __esModule: true,
  default: () => mockDims,
}));
jest.mock('../../src/platform/fx', () => ({ fetchLiveRates: jest.fn(async () => ({})) }));

const CURRENT = today().slice(0, 7);
const LAST = addMonths(CURRENT, -1);
/** The month as MonthSwitcher shows it: "Dec 2026". */
const short = (month: string) => `${monthLabel(month).slice(0, 3)} ${month.slice(0, 4)}`;

/** 1,000,000 of income last month, nothing assigned. */
async function seed(db: any) {
  const repo = createSqliteRepository(db, 'b1');
  const s = createServices(repo, () => 1000);
  await s.seedBudget('Home', ['Groceries']);
  const [rta] = await repo.list<Category>('categories', { systemKey: 'rta' });
  const cash = await s.createAccount({ name: 'Cash', type: 'cash', currency: 'IQD', startingBalance: 0 });
  await s.addTransaction({ accountId: cash.id, date: `${LAST}-01`, amount: 1_000_000, categoryId: rta.id });
}

function Root() {
  return (
    <SessionProvider client={null} deviceDb={testDeviceDb({ 'budget.id': 'b1' }, seed)}>
      <DataProvider>
        <Stack screenOptions={{ headerShown: false }} />
      </DataProvider>
    </SessionProvider>
  );
}

const open = (initialUrl: string) =>
  renderRouter(
    {
      _layout: Root,
      '(tabs)/_layout': require('../../app/(tabs)/_layout').default,
      '(tabs)/plan': require('../../app/(tabs)/plan').default,
      '(tabs)/reports': require('../../app/(tabs)/reports').default,
      '(tabs)/more': require('../../app/(tabs)/more').default,
      '(tabs)/accounts/_layout': require('../../app/(tabs)/accounts/_layout').default,
      '(tabs)/accounts/index': require('../../app/(tabs)/accounts/index').default,
      review: require('../../app/review').default,
    },
    { initialUrl },
  );

const press = async (name: string) => fireEvent.press(await screen.findByRole('button', { name }));
const plans = () => screen.queryAllByTestId('rta-amount', { includeHiddenElements: true });

describe('Assign it', () => {
  test.each([
    ['phone', 390],
    ['wide layout', 1280],
  ])('%s: returns to the one Plan at the current month, every time', async (_name, width) => {
    mockDims = { ...mockDims, width };
    await open('/plan');
    for (let round = 0; round < 2; round++) {
      // Plan is free to move away from the current month, also after an earlier Assign it.
      expect(await screen.findByText(short(CURRENT))).toBeTruthy();
      await press('Previous month');
      expect(await screen.findByText(short(LAST))).toBeTruthy();
      await act(async () => router.push('/review'));
      await press('Assign it');
      await waitFor(() => expect(screen).toHavePathname('/plan'));
      expect(await screen.findByText(short(CURRENT))).toBeTruthy();
      expect(plans()).toHaveLength(1);
      expect(screen.queryByTestId('review-summary', { includeHiddenElements: true })).toBeNull();
    }
  });
});

describe('/review month param', () => {
  beforeEach(() => {
    mockDims = { ...mockDims, width: 390 };
  });
  const title = (month: string) => screen.findByRole('header', { name: `Your ${monthLabel(month)}` });

  test('a valid month and the current month are shown', async () => {
    await open(`/review?month=${CURRENT}`);
    expect(await title(CURRENT)).toBeTruthy();
  });
  test('next month is invalid: last month is shown', async () => {
    await open(`/review?month=${addMonths(CURRENT, 1)}`);
    expect(await title(LAST)).toBeTruthy();
  });
  test('the last month of year 9999 does not hang', async () => {
    await open('/review?month=9999-12');
    expect(await title(LAST)).toBeTruthy();
  });
  test('a malformed month: last month is shown', async () => {
    await open('/review?month=2026-13');
    expect(await title(LAST)).toBeTruthy();
  });
});
