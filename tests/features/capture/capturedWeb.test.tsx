// Every name in this file is invented.
import React from 'react';
import { fireEvent, render, screen, waitFor } from '@testing-library/react-native';
import { createMemoryRepository } from '../../../src/data/memoryRepository';
import { createServices } from '../../../src/data/services';
import { DATE } from '../../support/capture';
import { pause, stopClock } from '../../support/captureScreens';

// On the web there is no device database: only the payments themselves are known, not their messages.
jest.mock('../../../src/features/session', () => ({
  useSession: () => ({ budgetId: 'b1' }),
  useSessionInternals: () => ({ native: false, db: null, client: null }),
}));
const mockData: { repo?: unknown; services?: unknown } = {};
jest.mock('../../../src/features/data', () => ({ useRepo: () => mockData.repo, useServices: () => mockData.services, useCheckCaptures: () => () => {} }));
jest.mock('expo-router', () => ({ useFocusEffect: () => {}, useNavigation: () => ({ addListener: () => () => {} }), useRouter: () => ({ push: jest.fn(), back: jest.fn(), canGoBack: () => true }) }));

import { CapturedScreen } from '../../../src/features/capture/CapturedScreen';
import { CaptureItemScreen } from '../../../src/features/capture/CaptureItemScreen';

beforeEach(async () => {
  stopClock();
  const repo = createMemoryRepository('b1');
  const services = createServices(repo, () => 1000);
  await services.seedBudget('Home', ['Groceries']);
  const cash = await services.createAccount({ name: 'Cash', type: 'cash', currency: 'IQD', startingBalance: 0 });
  await services.addTransaction({ id: 'a', accountId: cash.id, date: DATE, amount: -7_000, payeeName: 'Tea house', approved: false, categorySource: 'captured' });
  Object.assign(mockData, { repo, services });
});
afterEach(() => void jest.useRealTimers());

test('without a device database the list still has the payments to approve', async () => {
  await render(<CapturedScreen />);
  const name = 'Approve Tea house, IQD −7,000';
  await waitFor(() => expect(screen.getByRole('button', { name })).toBeEnabled());
  pause();
  await fireEvent.press(screen.getByRole('button', { name }));
  expect(await screen.findByText('Nothing to review.')).toBeTruthy();
});

test('a link to a message leads back to the list', async () => {
  await render(<CaptureItemScreen id="x" />);
  expect(await screen.findByText('This message is no longer here.')).toBeTruthy();
});
