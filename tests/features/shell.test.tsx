import { Stack } from 'expo-router';
import { fireEvent, renderRouter, screen, waitFor, within } from 'expo-router/testing-library';
import React from 'react';
import { createSqliteRepository } from '../../src/data/sqliteRepository';
import { createServices } from '../../src/data/services';
import { DataProvider } from '../../src/features/data';
import { SessionProvider } from '../../src/features/session';
import { testDeviceDb } from '../support/sessionFakes';

let mockDims = { width: 1280, height: 800, scale: 1, fontScale: 1 };
jest.mock('react-native/Libraries/Utilities/useWindowDimensions', () => ({
  __esModule: true,
  default: () => mockDims,
}));
jest.mock('../../src/platform/fx', () => ({ fetchLiveRates: jest.fn(async () => ({})) }));

const DATE = new Date().toISOString().slice(0, 10);

/** A seeded budget: a liability first, then two on-budget accounts with one expense each. */
async function seed(db: any) {
  const s = createServices(createSqliteRepository(db, 'b1'), () => 1000);
  await s.seedBudget('Home', ['Groceries']);
  const loan = await s.createAccount({ name: 'Ali loan', type: 'liability', currency: 'IQD', startingBalance: 0 });
  const card = await s.createAccount({ name: 'Qi Card', type: 'card', currency: 'IQD', startingBalance: 0 });
  const cash = await s.createAccount({ name: 'Cash', type: 'cash', currency: 'IQD', startingBalance: 0 });
  await s.addTransaction({ accountId: loan.id, date: DATE, amount: -1_000, payeeName: 'Loan payee' });
  await s.addTransaction({ accountId: card.id, date: DATE, amount: -7_000, payeeName: 'Kiosk' });
  await s.addTransaction({ accountId: cash.id, date: DATE, amount: -3_000, payeeName: 'Bakery' });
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

const routes = () => ({
  _layout: Root,
  '(tabs)/_layout': require('../../app/(tabs)/_layout').default,
  '(tabs)/plan': require('../../app/(tabs)/plan').default,
  '(tabs)/accounts/_layout': require('../../app/(tabs)/accounts/_layout').default,
  '(tabs)/accounts/index': require('../../app/(tabs)/accounts/index').default,
  '(tabs)/accounts/[id]': require('../../app/(tabs)/accounts/[id]').default,
  '(tabs)/reports': require('../../app/(tabs)/reports').default,
  '(tabs)/more': require('../../app/(tabs)/more').default,
});

describe('tabs layout', () => {
  test('≥1024 px: side navigation, and Plan beside the first on-budget account register', async () => {
    mockDims = { ...mockDims, width: 1280, height: 800 };
    await renderRouter(routes(), { initialUrl: '/plan' });
    const nav = await screen.findByTestId('side-nav');
    expect(within(nav).getByRole('tab', { name: 'Plan', selected: true })).toBeTruthy();
    expect(within(nav).getByRole('tab', { name: 'Accounts', selected: false })).toBeTruthy();
    expect(within(nav).getByRole('tab', { name: 'More', selected: false })).toBeTruthy();
    expect(within(nav).getAllByRole('tab').map((t) => t.props.accessibilityLabel)).toEqual(['Plan', 'Accounts', 'Reports', 'More']);
    // The side navigation replaces the bottom tab bar.
    expect(screen.queryByLabelText(/^Plan, tab/)).toBeNull();

    // Plan and the register side by side: Qi Card is the first on-budget account (the loan is not).
    expect(await screen.findByRole('button', { name: 'Add transaction' })).toBeTruthy();
    const pane = screen.getByTestId('register-pane');
    expect(await within(pane).findByRole('header', { name: 'Qi Card' })).toBeTruthy();
    expect(within(pane).getByText('Kiosk')).toBeTruthy();
    expect(within(pane).queryByLabelText('Back')).toBeNull();

    // The account switcher at the top of the pane changes the register.
    const switcher = within(pane).getByTestId('account-switcher');
    expect(within(switcher).queryByRole('button', { name: 'Ali loan' })).toBeNull();
    await fireEvent.press(within(switcher).getByRole('button', { name: 'Cash' }));
    expect(await within(pane).findByRole('header', { name: 'Cash' })).toBeTruthy();
    expect(within(pane).getByText('Bakery')).toBeTruthy();
    expect(within(pane).queryByText('Kiosk')).toBeNull();

    // Side navigation navigates.
    await fireEvent.press(within(nav).getByRole('tab', { name: 'Accounts' }));
    await waitFor(() => expect(screen).toHavePathname('/accounts'));
    expect(within(screen.getByTestId('side-nav')).getByRole('tab', { name: 'Accounts', selected: true })).toBeTruthy();
    expect(screen.queryByTestId('register-pane')).toBeNull();
  });

  test('<1024 px: bottom tabs and Plan alone; an account opens its register', async () => {
    mockDims = { ...mockDims, width: 390, height: 844 };
    const view = await renderRouter(routes(), { initialUrl: '/plan' });
    expect(await screen.findByRole('button', { name: 'Add transaction' })).toBeTruthy();
    expect(screen.queryByTestId('side-nav')).toBeNull();
    expect(screen.queryByTestId('register-pane')).toBeNull();
    expect(screen.getByLabelText(/^Plan, tab/)).toBeTruthy(); // the bottom tab bar
    expect(screen.getByLabelText(/^Reports, tab/)).toBeTruthy();
    await fireEvent.press(screen.getByLabelText(/^Reports, tab/));
    await waitFor(() => expect(screen).toHavePathname('/reports'));
    expect(await screen.findByRole('header', { name: 'Reports' })).toBeTruthy();
    await fireEvent.press(screen.getByLabelText(/^Accounts, tab/));
    await waitFor(() => expect(screen).toHavePathname('/accounts'));
    await fireEvent.press(await screen.findByRole('button', { name: /^Qi Card, / }));
    await waitFor(() => expect(view.getPathname()).toMatch(/^\/accounts\/.+/));
    expect(await screen.findByRole('header', { name: 'Qi Card' })).toBeTruthy();
    expect(screen.getByText('Kiosk')).toBeTruthy();
    expect(view.getPathname()).toMatch(/^\/accounts\/.+/); // stays on the register (no bounce to Plan)
  });
});
