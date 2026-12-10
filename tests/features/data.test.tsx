import React from 'react';
import { Text } from 'react-native';
import { act, render, screen, waitFor } from '@testing-library/react-native';
import { testDeviceDb } from '../support/sessionFakes';

jest.mock('../../src/platform/fx', () => ({ fetchLiveRates: jest.fn(async () => ({})) }));

import { fetchLiveRates } from '../../src/platform/fx';
import {
  DataProvider,
  defaultRepoFactory,
  type RepoFactory,
  useBudget,
  useDataReady,
  useDataStatus,
  useRepo,
  useServices,
} from '../../src/features/data';
import type { Repository } from '../../src/data/repository';
import { SessionProvider } from '../../src/features/session';
import { today } from '../../src/data/serviceUtils';
import type { Services } from '../../src/data/services';

const MONTH = today().slice(0, 7);

function Rta() {
  const view = useBudget(MONTH);
  return <Text testID="rta">{view ? String(view.readyToAssign) : 'loading'}</Text>;
}

type Out = { services?: Services; repo?: Repository };
function Probe({ out }: { out: Out }) {
  const ready = useDataReady();
  return ready ? <Inner out={out} /> : <Text>waiting</Text>;
}
function Inner({ out }: { out: Out }) {
  out.services = useServices();
  out.repo = useRepo();
  return <Rta />;
}

/** Local-only mode (no Supabase client): user 'local', budget from the budget.id setting. */
async function mountLocal() {
  const out: Out = {};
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
  return out as Required<Out>;
}

describe('data providers', () => {
  test('getRate throws a clear error when there is no rate, and picks up a new one', async () => {
    const { services, repo } = await mountLocal();
    const usd = { name: 'Dollars', type: 'cash' as const, currency: 'USD' as const, startingBalance: 10_000 };
    await expect(services.createAccount(usd)).rejects.toThrow(
      'No exchange rate for USD. Set one in Settings → Rates.',
    );
    await act(() => services.setManualRate('USD', 1_310_000));
    // The provider reloads rates on the write's change event; its read is queued on the db ahead
    // of this one, so once this read returns the new rate is in place.
    await act(async () => {
      await repo.list('rates');
    });
    let account: unknown;
    await act(async () => {
      account = await services.createAccount(usd);
    });
    expect(account).toMatchObject({ currency: 'USD' });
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

  /** Wraps the real repository so a test can make list() fail for one table. */
  function failingList(fail: { table: string | null }): RepoFactory {
    return (ctx) => {
      const repo = defaultRepoFactory(ctx);
      return {
        ...repo,
        async list(table: any, where?: any) {
          if (table === fail.table) throw new Error(`cannot read ${table}`);
          return repo.list(table, where);
        },
      } as Repository;
    };
  }

  function StatusProbe() {
    const s = useDataStatus();
    if (s.error) return <Text onPress={s.retry}>{`error: ${s.error}`}</Text>;
    return <Text>{s.ready ? 'data-ready' : 'data-loading'}</Text>;
  }

  test('a failed rates load surfaces an error instead of services, and retry loads again', async () => {
    const fail = { table: 'rates' as string | null };
    await render(
      <SessionProvider client={null} deviceDb={testDeviceDb({ 'budget.id': 'b1' })}>
        <DataProvider repoFactory={failingList(fail)}>
          <StatusProbe />
        </DataProvider>
      </SessionProvider>,
    );
    expect(await screen.findByText('error: cannot read rates')).toBeTruthy();
    fail.table = null;
    await act(async () => screen.getByText('error: cannot read rates').props.onPress());
    expect(await screen.findByText('data-ready')).toBeTruthy();
  });

  test('useBudget throws its load error to the nearest error boundary', async () => {
    const errors = jest.spyOn(console, 'error').mockImplementation(() => {}); // React logs caught errors
    class Boundary extends React.Component<{ children: React.ReactNode }, { error: Error | null }> {
      state = { error: null as Error | null };
      static getDerivedStateFromError(error: Error) {
        return { error };
      }
      render() {
        return this.state.error ? <Text>{`boundary: ${this.state.error.message}`}</Text> : this.props.children;
      }
    }
    await render(
      <SessionProvider client={null} deviceDb={testDeviceDb({ 'budget.id': 'b1' })}>
        <DataProvider repoFactory={failingList({ table: 'assignments' })}>
          <Boundary>
            <Probe out={{}} />
          </Boundary>
        </DataProvider>
      </SessionProvider>,
    );
    expect(await screen.findByText('boundary: cannot read assignments')).toBeTruthy();
    errors.mockRestore();
  });
});
