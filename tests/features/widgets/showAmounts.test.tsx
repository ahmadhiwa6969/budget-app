import React from 'react';
import { act, fireEvent, render, screen, waitFor } from '@testing-library/react-native';
import type { Services } from '../../../src/data/services';
import { DataProvider, useDataReady, useServices } from '../../../src/features/data';
import { SessionProvider } from '../../../src/features/session';
import { SecurityScreen } from '../../../src/features/settings/SecurityScreen';
import { getLiveTarget } from '../../../src/features/widgets/liveTarget';
import { testDeviceDb } from '../../support/sessionFakes';

const mockSetSnapshot = jest.fn(async (_s: any) => {});
jest.mock('../../../src/platform/widgets', () => ({
  widgetsAvailable: true,
  takePending: jest.fn(async () => []),
  completeEntries: jest.fn(async () => {}),
  setSnapshot: (s: any) => mockSetSnapshot(s),
  clearAll: jest.fn(async () => {}),
}));
jest.mock('react-native-safe-area-context', () => ({ useSafeAreaInsets: () => ({ top: 0, bottom: 0, left: 0, right: 0 }) }));
jest.mock('expo-router', () => ({
  ...jest.requireActual('expo-router'),
  useRouter: () => ({ push: jest.fn(), back: jest.fn(), navigate: jest.fn(), replace: jest.fn() }),
}));

const out: { services?: Services } = {};
function Probe() {
  return useDataReady() ? <Inner /> : null;
}
function Inner() {
  out.services = useServices();
  return <SecurityScreen />;
}

test('turning "Show amounts on widgets" off republishes the widgets at once with every amount hidden', async () => {
  const device = testDeviceDb({ 'budget.id': 'b1' });
  await render(
    <SessionProvider client={null} deviceDb={device}>
      <DataProvider>
        <Probe />
      </DataProvider>
    </SessionProvider>,
  );
  await waitFor(() => expect(out.services).toBeDefined());
  await act(async () => {
    await out.services!.seedBudget('Home', ['Groceries']);
    await out.services!.createAccount({ name: 'Cash', type: 'cash', currency: 'IQD', startingBalance: 133_000 });
  });
  await waitFor(() => expect(getLiveTarget()).not.toBeNull());
  await waitFor(() => expect(mockSetSnapshot.mock.calls.at(-1)?.[0].accounts).toHaveLength(1), { timeout: 3000 });
  expect(mockSetSnapshot.mock.calls.at(-1)![0]).toMatchObject({ showAmounts: true, accounts: [{ balanceText: 'IQD 133,000' }] });

  const before = mockSetSnapshot.mock.calls.length;
  await fireEvent(await screen.findByLabelText('Show amounts on widgets'), 'valueChange', false);
  // No repository change, sync or foregrounding: the toggle itself republishes.
  await waitFor(() => expect(mockSetSnapshot.mock.calls.length).toBeGreaterThan(before));
  const snap = mockSetSnapshot.mock.calls.at(-1)![0];
  expect(snap.showAmounts).toBe(false);
  expect(snap.rtaText).toBe('•••••');
  expect(snap.accounts.map((a: any) => a.balanceText)).toEqual(['•••••']);
});
