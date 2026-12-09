import React from 'react';
import { Text } from 'react-native';
import { act, fireEvent, renderRouter, screen, waitFor } from 'expo-router/testing-library';
import { render } from '@testing-library/react-native';
import { fakeSupabase, fakeSyncEngine, testDeviceDb } from '../support/sessionFakes';

let mockClient: any = null;
let mockDriver: any = null;
let mockEngine: any = null;

jest.mock('../../src/platform/supabase', () => ({
  get supabase() {
    return mockClient;
  },
  get isSupabaseConfigured() {
    return mockClient != null;
  },
}));
jest.mock('../../src/data/deviceDb', () => ({
  get deviceDbDriver() {
    return mockDriver;
  },
}));
jest.mock('../../src/data/sync/syncEngine', () => ({
  ...jest.requireActual('../../src/data/sync/syncEngine'),
  createSyncEngine: jest.fn(() => mockEngine),
  supabaseRemote: jest.fn(() => ({})),
}));
jest.mock('../../src/platform/fx', () => ({ fetchLiveRates: jest.fn(async () => ({})) }));
jest.mock('expo-local-authentication', () => ({
  SecurityLevel: { NONE: 0 },
  getEnrolledLevelAsync: jest.fn(async () => 0),
  authenticateAsync: jest.fn(async () => ({ success: true })),
}));

import { getSetting, readOutbox } from '../../src/data/sqliteRepository';
import { DataProvider, useDataReady, useRepo } from '../../src/features/data';
import { SessionProvider, UnsyncedChangesError, useSession } from '../../src/features/session';
import type { Account } from '../../src/domain/types';

const routes = () => ({
  _layout: require('../../app/_layout').default,
  index: require('../../app/index').default,
  '(auth)/sign-in': require('../../app/(auth)/sign-in').default,
  '(auth)/sign-up': require('../../app/(auth)/sign-up').default,
  'onboarding/index': require('../../app/onboarding/index').default,
  '(tabs)/_layout': require('../../app/(tabs)/_layout').default,
  '(tabs)/plan': require('../../app/(tabs)/plan').default,
  '(tabs)/accounts/index': require('../../app/(tabs)/accounts/index').default,
  '(tabs)/more': require('../../app/(tabs)/more').default,
});

beforeEach(() => {
  mockEngine = fakeSyncEngine();
});

describe('routing', () => {
  test('routes to onboarding when no budget', async () => {
    mockClient = fakeSupabase({ user: { id: 'u1', email: 'me@example.com' }, members: [] });
    mockDriver = testDeviceDb();
    await renderRouter(routes(), { initialUrl: '/' });
    await waitFor(() => expect(screen).toHavePathname('/onboarding'));
    expect(mockClient.from).toHaveBeenCalledWith('budget_members');
  });

  test('routes to sign-in without a session', async () => {
    mockClient = fakeSupabase({ user: null });
    mockDriver = testDeviceDb();
    await renderRouter(routes(), { initialUrl: '/' });
    await waitFor(() => expect(screen).toHavePathname('/sign-in'));
    expect(screen.getByLabelText('Continue with Google')).toBeTruthy();
  });

  test('a discovered budget membership is stored and routes to the tabs', async () => {
    mockClient = fakeSupabase({ user: { id: 'u1', email: 'me@example.com' }, members: [{ budget_id: 'b-remote' }] });
    mockDriver = testDeviceDb();
    await renderRouter(routes(), { initialUrl: '/' });
    await waitFor(() => expect(screen).toHavePathname('/plan'));
    expect(await getSetting(mockDriver.opened[0], 'budget.id')).toBe('b-remote');
    await waitFor(() => expect(mockEngine.start).toHaveBeenCalled());
  });

  test('a failed budget lookup shows the retry screen, not onboarding, until the server answers', async () => {
    const opts = { user: { id: 'u1', email: 'me@example.com' }, members: [{ budget_id: 'b-remote' }], lookupError: true };
    mockClient = fakeSupabase(opts);
    mockDriver = testDeviceDb();
    await renderRouter(routes(), { initialUrl: '/' });
    expect(await screen.findByText("Can't reach the server to load your budget.")).toBeTruthy();
    expect(screen).not.toHavePathname('/onboarding');
    expect(await getSetting(mockDriver.opened[0], 'budget.id')).toBeNull();

    opts.lookupError = false; // back online
    await fireEvent.press(screen.getByLabelText('Retry'));
    await waitFor(() => expect(screen).toHavePathname('/plan'));
    expect(screen.queryByText("Can't reach the server to load your budget.")).toBeNull();
    expect(await getSetting(mockDriver.opened[0], 'budget.id')).toBe('b-remote');
  });

  test('local-only (Supabase unconfigured) skips sign-in and uses the stored budget', async () => {
    mockClient = null;
    mockDriver = testDeviceDb({ 'budget.id': 'b-local' });
    await renderRouter(routes(), { initialUrl: '/' });
    await waitFor(() => expect(screen).toHavePathname('/plan'));
    expect(mockEngine.start).not.toHaveBeenCalled();
  });
});

describe('session', () => {
  type Captured = { session: ReturnType<typeof useSession>; repo: ReturnType<typeof useRepo> | null };
  function Probe({ out }: { out: Partial<Captured> }) {
    out.session = useSession();
    const s = out.session;
    const dataReady = useDataReady();
    if (dataReady) return <RepoProbe out={out} />;
    return <Text>{!s.ready ? 'loading' : s.budgetId ? 'loading-data' : 'no-budget'}</Text>;
  }
  function RepoProbe({ out }: { out: Partial<Captured> }) {
    out.repo = useRepo();
    return <Text>ready</Text>;
  }
  async function mount(client: any, driver: any) {
    const out: Partial<Captured> = {};
    await render(
      <SessionProvider client={client} deviceDb={driver}>
        <DataProvider>
          <Probe out={out} />
        </DataProvider>
      </SessionProvider>,
    );
    return out as Captured;
  }

  test('signOut refuses with UnsyncedChangesError while the outbox is non-empty', async () => {
    const client = fakeSupabase({ user: { id: 'u1', email: 'me@example.com' } });
    const driver = testDeviceDb({ 'budget.id': 'b1', 'auth.userId': 'u1' });
    const out = await mount(client, driver);
    await screen.findByText('ready');
    await act(async () => {
      await out.repo!.upsert<Account>('accounts', {
        name: 'Cash', type: 'cash', currency: 'IQD', closed: false, sort: 0, icon: null,
      });
    });
    expect((await readOutbox(driver.opened[0], 10)).length).toBe(1);

    await expect(out.session.signOut()).rejects.toBeInstanceOf(UnsyncedChangesError);
    expect(mockEngine.syncNow).toHaveBeenCalled();
    expect(client.auth.signOut).not.toHaveBeenCalled();
    expect(driver.destroy).not.toHaveBeenCalled();

    await act(() => out.session.signOut({ force: true }));
    expect(client.auth.signOut).toHaveBeenCalled();
    expect(mockEngine.stop).toHaveBeenCalled();
    expect(driver.destroy).toHaveBeenCalledWith(driver.opened[0]);
    expect(driver.opened).toHaveLength(2); // a fresh db for the next sign-in
    expect(out.session.user).toBeNull();
    expect(out.session.budgetId).toBeNull();
  });

  test('signOut after a clean sync wipes the local db without asking', async () => {
    const client = fakeSupabase({ user: { id: 'u1', email: 'me@example.com' } });
    const driver = testDeviceDb({ 'budget.id': 'b1', 'auth.userId': 'u1' });
    const out = await mount(client, driver);
    await screen.findByText('ready');
    await act(() => out.session.signOut());
    expect(driver.destroy).toHaveBeenCalledTimes(1);
    expect(out.session.user).toBeNull();
  });

  test('a different user signing in wipes the local db first', async () => {
    const client = fakeSupabase({ user: { id: 'u2', email: 'other@example.com' } });
    const driver = testDeviceDb({ 'budget.id': 'b-old', 'auth.userId': 'u1' });
    const out = await mount(client, driver);
    await screen.findByText('no-budget');
    expect(driver.destroy).toHaveBeenCalledWith(driver.opened[0]);
    expect(await getSetting(driver.opened[1], 'auth.userId')).toBe('u2');
    expect(out.session.budgetId).toBeNull();
  });

  test('createBudget refuses while the budget lookup has failed', async () => {
    const client = fakeSupabase({ user: { id: 'u1', email: 'me@example.com' }, lookupError: true });
    const driver = testDeviceDb();
    const out = await mount(client, driver);
    await waitFor(() => expect(out.session.budgetUnknown).toBe(true));
    expect(out.session.budgetId).toBeNull();
    await expect(out.session.createBudget('Home')).rejects.toThrow("Can't reach the server to load your budget.");
    expect(await getSetting(driver.opened[0], 'budget.id')).toBeNull();
  });

  test('createBudget stores a local budget row and the budget.id setting', async () => {
    const client = fakeSupabase({ user: { id: 'u1', email: 'me@example.com' } });
    const driver = testDeviceDb();
    const out = await mount(client, driver);
    await screen.findByText('no-budget');
    let id = '';
    await act(async () => {
      id = await out.session.createBudget('Home');
    });
    expect(id).toMatch(/^[0-9a-f-]{36}$/);
    expect(await getSetting(driver.opened[0], 'budget.id')).toBe(id);
    await screen.findByText('ready');
    expect(await out.repo!.get<{ name: string }>('budgets', id)).toMatchObject({ name: 'Home' });
    expect(client.rpc).not.toHaveBeenCalled(); // remote creation is left to sync's ensureBudget
  });
});
