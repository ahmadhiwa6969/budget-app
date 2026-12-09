import React from 'react';
import { Text } from 'react-native';
import { act, render, screen, waitFor } from '@testing-library/react-native';
import { testDeviceDb } from '../support/sessionFakes';

jest.mock('../../src/platform/fx', () => ({ fetchLiveRates: jest.fn(async () => ({})) }));

import { fetchLiveRates } from '../../src/platform/fx';
import { DataProvider, useBudget, useDataReady, useServices } from '../../src/features/data';
import { SessionProvider } from '../../src/features/session';
import { today } from '../../src/data/serviceUtils';
import type { Services } from '../../src/data/services';

const MONTH = today().slice(0, 7);

function Rta() {
  const view = useBudget(MONTH);
  return <Text testID="rta">{view ? String(view.readyToAssign) : 'loading'}</Text>;
}

function Probe({ out }: { out: { services?: Services } }) {
  const ready = useDataReady();
  return ready ? <Inner out={out} /> : <Text>waiting</Text>;
}
function Inner({ out }: { out: { services?: Services } }) {
  out.services = useServices();
  return <Rta />;
}

/** Local-only mode (no Supabase client): user 'local', budget from the budget.id setting. */
async function mountLocal() {
  const out: { services?: Services } = {};
  await render(
    <SessionProvider client={null} deviceDb={testDeviceDb({ 'budget.id': 'b1' })}>
      <DataProvider>
        <Probe out={out} />
      </DataProvider>
    </SessionProvider>,
  );
  await waitFor(() => expect(screen.getByTestId('rta')).toHaveTextContent('0'));
  await act(async () => {
    await out.services!.seedBudget('Home', []);
  });
  return out as { services: Services };
}

describe('data providers', () => {
  test('getRate throws a clear error when there is no rate, and picks up a new one', async () => {
    const { services } = await mountLocal();
    const usd = { name: 'Dollars', type: 'cash' as const, currency: 'USD' as const, startingBalance: 10_000 };
    await expect(services.createAccount(usd)).rejects.toThrow(
      'No exchange rate for USD. Set one in Settings → Rates.',
    );
    await act(() => services.setManualRate('USD', 1_310_000));
    await waitFor(async () => expect(await services.createAccount(usd)).toMatchObject({ currency: 'USD' }));
  });

  test('refreshes live rates once, after the budget is seeded', async () => {
    (fetchLiveRates as jest.Mock).mockClear();
    await mountLocal();
    await waitFor(() => expect(fetchLiveRates).toHaveBeenCalledTimes(1));
  });

  test('useBudget recomputes after a repo write', async () => {
    const { services } = await mountLocal();
    expect(screen.getByTestId('rta')).toHaveTextContent('0');
    await act(async () => {
      await services.createAccount({ name: 'Cash', type: 'cash', currency: 'IQD', startingBalance: 350_000 });
    });
    await waitFor(() => expect(screen.getByTestId('rta')).toHaveTextContent('350000'));
  });
});
