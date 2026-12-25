import React from 'react';
import { Text } from 'react-native';
import { act, fireEvent, renderRouter, screen, waitFor } from 'expo-router/testing-library';
import { render } from '@testing-library/react-native';
import { phoneFiles } from '../support/phoneFiles';
import { fakeSupabase, fakeSyncEngine, testDeviceDb } from '../support/sessionFakes';

let mockClient: any = null;
let mockDriver: any = null;
let mockEngine: any = null;
const mockPhone = phoneFiles();
jest.mock('../../src/platform/nativeFiles', () => ({ loadFileSystem: async () => mockPhone.fs, loadSharing: async () => ({}) }));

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
jest.mock('../../src/platform/widgets', () => ({ widgetsAvailable: false, clearAll: jest.fn(async () => {}) }));
jest.mock('../../src/platform/notifications', () => ({
  notificationsSupported: true,
  reminderPermission: jest.fn(async () => 'undetermined'),
  requestReminderPermission: jest.fn(async () => 'denied'),
  rescheduleReminders: jest.fn(async () => {}),
  cancelAllReminders: jest.fn(async () => {}),
  onReminderTap: jest.fn(() => () => {}),
}));
jest.mock('../../src/platform/notificationCapture', () => ({
  captureAvailable: true,
  readCaptureQueue: jest.fn(async () => []),
  ackCaptureQueue: jest.fn(async () => {}),
  clearNativeCapture: jest.fn(async () => {}),
  captureStatus: jest.fn(async () => ({})),
}));
jest.mock('../../src/platform/fx', () => ({ fetchLiveRates: jest.fn(async () => ({})) }));
jest.mock('expo-local-authentication', () => ({
  SecurityLevel: { NONE: 0 },
  getEnrolledLevelAsync: jest.fn(async () => 0),
  authenticateAsync: jest.fn(async () => ({ success: true })),
}));

import { cancelAllReminders } from '../../src/platform/notifications';
import { clearNativeCapture } from '../../src/platform/notificationCapture';
import { clearAll } from '../../src/platform/widgets';
import { captureStore } from '../../src/data/captureStore';
import { captureGeneration } from '../../src/features/capture/clear';
import { createSqliteRepository, getSetting, readOutbox } from '../../src/data/sqliteRepository';
import { DataProvider, useDataReady, useRepo } from '../../src/features/data';
import { SessionProvider, UnsyncedChangesError, useSession } from '../../src/features/session';
import type { Account, Budget, Category } from '../../src/domain/types';
import { NO_ANSWER } from '../../src/platform/limitedFetch';

const CASH = { name: 'Cash', type: 'cash', currency: 'IQD', closed: false, sort: 0, icon: null } as const;
/** An unsynced local write by the previous account. */
const unsyncedRow = async (db: any) => {
  await createSqliteRepository(db, 'b-old').upsert<Account>('accounts', { ...CASH });
};
/** Marks the budget as already seeded (it has its Ready to Assign category), so it routes to Plan. */
const seededBudget = (budgetId: string) => async (db: any) => {
  await createSqliteRepository(db, budgetId).upsert<Category>('categories', {
    groupId: 'g', name: 'Inflow: Ready to Assign', sort: 0, hidden: true, icon: null, color: null, systemKey: 'rta', target: null,
  });
};
/** A first sync that pulls the (already seeded) remote budget into the empty device DB. */
const pullBudget = (budgetId: string) =>
  jest.fn(async () => {
    await seededBudget(budgetId)(mockDriver.opened[0]);
    return { status: 'idle' as const, pushed: 0, pulled: 1 };
  });
const OLD_ACCOUNT = { 'budget.id': 'b-old', 'auth.userId': 'u1', 'auth.email': 'old@example.com' };
const CONFLICT_TEXT = "This phone has changes from old@example.com that haven't synced.";

/** The session handles auth events on a 0 ms timer: let a pending one (e.g. SIGNED_OUT) land inside act. */
const flushAuthEvents = () =>
  act(async () => {
    await new Promise((r) => setTimeout(r, 0));
  });

const routes = () => ({
  _layout: require('../../app/_layout').default,
  index: require('../../app/index').default,
  '(auth)/sign-in': require('../../app/(auth)/sign-in').default,
  '(auth)/sign-up': require('../../app/(auth)/sign-up').default,
  'onboarding/index': require('../../app/onboarding/index').default,
  add: require('../../app/add').default,
  '(tabs)/_layout': require('../../app/(tabs)/_layout').default,
  '(tabs)/plan': require('../../app/(tabs)/plan').default,
  '(tabs)/accounts/_layout': require('../../app/(tabs)/accounts/_layout').default,
  '(tabs)/accounts/index': require('../../app/(tabs)/accounts/index').default,
  '(tabs)/accounts/[id]': require('../../app/(tabs)/accounts/[id]').default,
  '(tabs)/reports': require('../../app/(tabs)/reports').default,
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
    mockEngine.syncNow = pullBudget('b-remote');
    await renderRouter(routes(), { initialUrl: '/' });
    await waitFor(() => expect(screen).toHavePathname('/plan'));
    expect(await getSetting(mockDriver.opened[0], 'budget.id')).toBe('b-remote');
    await waitFor(() => expect(mockEngine.start).toHaveBeenCalled());
  });

  test('M3: with two memberships the oldest budget (lowest uuidv7) is picked, deterministically', async () => {
    const members = [{ budget_id: '0190000b-0000-7000-8000-000000000000' }, { budget_id: '0190000a-0000-7000-8000-000000000000' }];
    mockClient = fakeSupabase({ user: { id: 'u1', email: 'me@example.com' }, members });
    mockDriver = testDeviceDb();
    mockEngine.syncNow = pullBudget('0190000a-0000-7000-8000-000000000000');
    await renderRouter(routes(), { initialUrl: '/' });
    await waitFor(() => expect(screen).toHavePathname('/plan'));
    expect(await getSetting(mockDriver.opened[0], 'budget.id')).toBe('0190000a-0000-7000-8000-000000000000');
  });

  test('a failed budget lookup shows the retry screen, not onboarding, until the server answers', async () => {
    const opts = { user: { id: 'u1', email: 'me@example.com' }, members: [{ budget_id: 'b-remote' }], lookupError: true };
    mockClient = fakeSupabase(opts);
    mockDriver = testDeviceDb();
    mockEngine.syncNow = pullBudget('b-remote');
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

  test('a different account with unsynced changes on the phone gets the Erase/Cancel screen', async () => {
    mockClient = fakeSupabase({ user: { id: 'u2', email: 'new@example.com' } });
    mockDriver = testDeviceDb(OLD_ACCOUNT, unsyncedRow);
    await renderRouter(routes(), { initialUrl: '/' });
    expect(await screen.findByText(CONFLICT_TEXT)).toBeTruthy();
    expect(screen.getByText('Sign in as that account to sync them, or erase them.')).toBeTruthy();
    expect(mockDriver.destroy).not.toHaveBeenCalled();
    expect(screen).not.toHavePathname('/onboarding');

    await fireEvent.press(screen.getByLabelText('Erase'));
    await waitFor(() => expect(screen).toHavePathname('/onboarding'));
    expect(mockDriver.destroy).toHaveBeenCalledWith(mockDriver.opened[0]);
    expect(await getSetting(mockDriver.opened[1], 'auth.userId')).toBe('u2');
    expect(screen.queryByText(CONFLICT_TEXT)).toBeNull();
  });

  test('local-only (Supabase unconfigured) skips sign-in and uses the stored budget', async () => {
    mockClient = null;
    mockDriver = testDeviceDb({ 'budget.id': 'b-local' }, seededBudget('b-local'));
    await renderRouter(routes(), { initialUrl: '/' });
    await waitFor(() => expect(screen).toHavePathname('/plan'));
    expect(mockEngine.start).not.toHaveBeenCalled();
  });
});

describe('session', () => {
  beforeEach(() => jest.useRealTimers()); // renderRouter (routing tests) leaves fake timers on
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

  test('sign-out calls clearAll and cancels the reminders (neither shows the old budget)', async () => {
    const client = fakeSupabase({ user: { id: 'u1', email: 'me@example.com' } });
    const driver = testDeviceDb({ 'budget.id': 'b1', 'auth.userId': 'u1' });
    const out = await mount(client, driver);
    await screen.findByText('ready');
    (clearAll as jest.Mock).mockClear();
    (cancelAllReminders as jest.Mock).mockClear();
    await act(() => out.session.signOut());
    await flushAuthEvents();
    expect(clearAll).toHaveBeenCalled();
    expect(cancelAllReminders).toHaveBeenCalled();
  });

  test('a different user signing in (wipe) cancels the old account\'s reminders', async () => {
    (cancelAllReminders as jest.Mock).mockClear();
    const driver = testDeviceDb(OLD_ACCOUNT);
    await mount(fakeSupabase({ user: { id: 'u2', email: 'new@example.com' } }), driver);
    await screen.findByText('no-budget');
    expect(driver.destroy).toHaveBeenCalled();
    expect(cancelAllReminders).toHaveBeenCalled();
  });

  test('every signed-out path clears the widgets: no session, account conflict, cancel, erase-and-continue', async () => {
    // No session at all (adoptNow(null)).
    (clearAll as jest.Mock).mockClear();
    const noUser = await mount(fakeSupabase({ user: null }), testDeviceDb({ 'budget.id': 'b1' }));
    await waitFor(() => expect(noUser.session.user).toBeNull());
    await waitFor(() => expect(clearAll).toHaveBeenCalled());
    await act(async () => {});

    // Account conflict, then cancel.
    (clearAll as jest.Mock).mockClear();
    const client = fakeSupabase({ user: { id: 'u2', email: 'new@example.com' } });
    const out = await mount(client, testDeviceDb(OLD_ACCOUNT, unsyncedRow));
    await waitFor(() => expect(out.session.accountConflict).toEqual({ oldAccount: 'old@example.com', hasChanges: true, photos: 0 }));
    expect(clearAll).toHaveBeenCalled(); // the conflict itself
    (clearAll as jest.Mock).mockClear();
    await act(() => out.session.cancelAccountSwitch());
    await flushAuthEvents();
    expect(clearAll).toHaveBeenCalled(); // cancelling

    // Conflict, then erase-and-continue (wipe).
    (clearAll as jest.Mock).mockClear();
    const out2 = await mount(fakeSupabase({ user: { id: 'u2', email: 'new@example.com' } }), testDeviceDb(OLD_ACCOUNT, unsyncedRow));
    await waitFor(() => expect(out2.session.accountConflict).not.toBeNull());
    (clearAll as jest.Mock).mockClear();
    await act(() => out2.session.eraseAndContinue());
    expect(clearAll).toHaveBeenCalled();
  });

  describe('payment capture', () => {
    const app = { pkg: 'test.pay', label: 'Test Pay', iqdAccountId: null, usdAccountId: null };
    // An invented message.
    const message = {
      id: 'i1', pkg: 'test.pay', postedAt: Date.now(), text: 'Invented 5,000 IQD', status: 'check', reason: 'new_message', detail: null,
      signedAmount: null, currency: null, transactionId: null, keepBoth: false,
    } as const;
    const rule = {
      id: 'r1', pkg: 'test.pay', shape: 'invented {IQD}', action: 'spent', amountIndex: 0, currency: 'IQD', reading: 'plain', payeeId: null, otherAccountId: null,
    } as const;
    const captured = async (db: any) => {
      const store = captureStore(db);
      await store.saveApps([app]);
      await store.addItem(message);
      await store.saveRule(rule);
      await store.saveName({ key: 'zagros', payeeId: 'p1' });
    };
    const left = async (db: any) => {
      const store = captureStore(db);
      return (await Promise.all([store.apps(), store.items(), store.rules(), store.names()])).map((r) => r.length);
    };
    const all = [1, 1, 1, 1];
    const none = [0, 0, 0, 0];
    const me = { id: 'u1', email: 'me@example.com' };
    const other = { id: 'u2', email: 'new@example.com' };
    beforeEach(() => (clearNativeCapture as jest.Mock).mockClear());

    test('sign-out clears it, on the phone and in the database', async () => {
      const driver = testDeviceDb({ 'budget.id': 'b1', 'auth.userId': 'u1' }, captured);
      const out = await mount(fakeSupabase({ user: me }), driver);
      await screen.findByText('ready');
      expect(await left(driver.opened[0])).toEqual(all);
      expect(clearNativeCapture).not.toHaveBeenCalled();
      await act(() => out.session.signOut());
      await flushAuthEvents();
      expect(clearNativeCapture).toHaveBeenCalled();
      expect(await left(driver.opened[0])).toEqual(none);
    });

    test('a refused sign-out stops the work in progress, so that nothing comes in after the check, and keeps the rest', async () => {
      const driver = testDeviceDb({ 'budget.id': 'b1', 'auth.userId': 'u1' }, async (db) => {
        await captured(db);
        await unsyncedRow(db);
      });
      const out = await mount(fakeSupabase({ user: me }), driver);
      await screen.findByText('ready');
      const before = captureGeneration();
      await expect(out.session.signOut()).rejects.toBeInstanceOf(UnsyncedChangesError);
      expect(captureGeneration()).not.toBe(before);
      expect(clearNativeCapture).not.toHaveBeenCalled();
      expect(await left(driver.opened[0])).toEqual(all);
    });

    test('an account switch clears it', async () => {
      const driver = testDeviceDb({ 'budget.id': 'b-old', 'auth.userId': 'u1' }, captured);
      await mount(fakeSupabase({ user: other }), driver);
      await screen.findByText('no-budget');
      expect(clearNativeCapture).toHaveBeenCalled();
      expect(await left(driver.opened[0])).toEqual(none);
    });

    test('an account conflict clears it, and so does cancelling the switch', async () => {
      const driver = testDeviceDb(OLD_ACCOUNT, async (db) => {
        await captured(db);
        await unsyncedRow(db);
      });
      const out = await mount(fakeSupabase({ user: other }), driver);
      await waitFor(() => expect(out.session.accountConflict).not.toBeNull());
      await waitFor(async () => expect(await left(driver.opened[0])).toEqual(none));
      expect(clearNativeCapture).toHaveBeenCalled();
      await act(() => captured(driver.opened[0]));
      (clearNativeCapture as jest.Mock).mockClear();
      await act(() => out.session.cancelAccountSwitch());
      await flushAuthEvents();
      expect(clearNativeCapture).toHaveBeenCalled();
      expect(await left(driver.opened[0])).toEqual(none);
    });

    test('opening offline with an expired login stops it and keeps everything; a sign-out that follows clears it', async () => {
      const client = fakeSupabase({ user: null });
      const driver = testDeviceDb({ 'budget.id': 'b1', 'auth.userId': 'u1' }, captured);
      const before = captureGeneration();
      (clearAll as jest.Mock).mockClear();
      const out = await mount(client, driver);
      await waitFor(() => expect(out.session.ready).toBe(true));
      await waitFor(() => expect(clearAll).toHaveBeenCalled()); // widgets as before
      await flushAuthEvents();
      expect(out.session.user).toBeNull();
      expect(captureGeneration()).not.toBe(before);
      expect(clearNativeCapture).not.toHaveBeenCalled();
      expect(await left(driver.opened[0])).toEqual(all);

      await act(async () => void (await client.auth.signOut()));
      await flushAuthEvents();
      expect(clearNativeCapture).toHaveBeenCalled();
      expect(await left(driver.opened[0])).toEqual(none);
    });

    test('opening without a login on a phone that nobody signed in to clears it', async () => {
      const driver = testDeviceDb({}, captured);
      const out = await mount(fakeSupabase({ user: null }), driver);
      await waitFor(() => expect(out.session.ready).toBe(true));
      await waitFor(async () => expect(await left(driver.opened[0])).toEqual(none));
      expect(clearNativeCapture).toHaveBeenCalled();
    });

    test('a phone that cannot be cleared does not hold up the sign-out', async () => {
      const warn = jest.spyOn(console, 'warn').mockImplementation(() => {});
      const driver = testDeviceDb({ 'budget.id': 'b1', 'auth.userId': 'u1' }, captured);
      const out = await mount(fakeSupabase({ user: me }), driver);
      await screen.findByText('ready');
      (clearNativeCapture as jest.Mock).mockRejectedValueOnce(new Error('no space'));
      await act(() => out.session.signOut());
      await flushAuthEvents();
      expect(out.session.user).toBeNull();
      expect(driver.destroy).toHaveBeenCalledTimes(1);
      expect(warn.mock.calls).toEqual([['Captured payments could not all be erased from this phone.']]);
      warn.mockRestore();
    });
  });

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
    await flushAuthEvents();
    expect(client.auth.signOut).toHaveBeenCalled();
    expect(mockEngine.stop).toHaveBeenCalled();
    expect(driver.destroy).toHaveBeenCalledWith(driver.opened[0]);
    expect(driver.opened).toHaveLength(2); // a fresh db for the next sign-in
    expect(out.session.user).toBeNull();
    expect(out.session.budgetId).toBeNull();
  });

  test('signOut checks the outbox only after sync has stopped, and restarts sync when it refuses', async () => {
    const client = fakeSupabase({ user: { id: 'u1', email: 'me@example.com' } });
    const driver = testDeviceDb({ 'budget.id': 'b1', 'auth.userId': 'u1' });
    const out = await mount(client, driver);
    await screen.findByText('ready');
    // An automatic write (rates / revaluation) lands while sync is being stopped for sign-out.
    mockEngine.stop.mockImplementationOnce(() => {
      void out.repo!.upsert<Account>('accounts', { name: 'Late', type: 'cash', currency: 'IQD', closed: false, sort: 0, icon: null });
    });
    mockEngine.start.mockClear();
    await expect(out.session.signOut()).rejects.toBeInstanceOf(UnsyncedChangesError);
    expect(client.auth.signOut).not.toHaveBeenCalled();
    expect(driver.destroy).not.toHaveBeenCalled();
    expect(mockEngine.start).toHaveBeenCalledTimes(1); // still signed in: sync resumes
  });

  test('signOut after a clean sync wipes the local db without asking', async () => {
    const client = fakeSupabase({ user: { id: 'u1', email: 'me@example.com' } });
    const driver = testDeviceDb({ 'budget.id': 'b1', 'auth.userId': 'u1' });
    const out = await mount(client, driver);
    await screen.findByText('ready');
    await act(() => out.session.signOut());
    await flushAuthEvents();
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

  test('cancelling an account switch signs the new user out and keeps the old changes', async () => {
    const client = fakeSupabase({ user: { id: 'u2', email: 'new@example.com' } });
    const driver = testDeviceDb(OLD_ACCOUNT, unsyncedRow);
    const out = await mount(client, driver);
    await waitFor(() => expect(out.session.accountConflict).toEqual({ oldAccount: 'old@example.com', hasChanges: true, photos: 0 }));
    expect(out.session.user).toBeNull();

    await act(() => out.session.cancelAccountSwitch());
    await flushAuthEvents();
    expect(client.auth.signOut).toHaveBeenCalled();
    expect(driver.destroy).not.toHaveBeenCalled();
    expect(out.session.accountConflict).toBeNull();
    expect(out.session.user).toBeNull();
    expect((await readOutbox(driver.opened[0], 10)).length).toBe(1);
    expect(await getSetting(driver.opened[0], 'auth.userId')).toBe('u1');
  });

  test('a failed wipe shows an error with Retry instead of hanging, and retry completes it', async () => {
    const client = fakeSupabase({ user: { id: 'u2', email: 'new@example.com' } });
    const driver = testDeviceDb({ 'budget.id': 'b-old', 'auth.userId': 'u1' });
    driver.destroy.mockRejectedValueOnce(new Error('disk busy'));
    const out = await mount(client, driver);
    await waitFor(() => expect(out.session.error).toBe('disk busy'));
    expect(driver.opened).toHaveLength(1); // the old db is still the current one

    await act(() => out.session.retrySession());
    expect(out.session.error).toBeNull();
    expect(out.session.user).toEqual({ id: 'u2', email: 'new@example.com' });
    expect(driver.destroy).toHaveBeenCalledTimes(2);
    expect(await getSetting(driver.opened[1], 'auth.userId')).toBe('u2');
  });

  test('sign-out waits for an in-flight sync before closing the database', async () => {
    const client = fakeSupabase({ user: { id: 'u1', email: 'me@example.com' } });
    const driver = testDeviceDb({ 'budget.id': 'b1', 'auth.userId': 'u1' });
    const out = await mount(client, driver);
    await screen.findByText('ready');

    // An interval run starts while signing out: the engine reports 'syncing' and syncNow()
    // returns that run until it finishes.
    let finish = () => {};
    const run = new Promise((r) => (finish = () => r({ status: 'idle', pushed: 0, pulled: 0 })));
    client.auth.signOut.mockImplementationOnce(async () => {
      mockEngine.status = 'syncing';
      mockEngine.syncNow.mockImplementation(() => run);
      return { error: null };
    });
    const done = out.session.signOut({ force: true });
    await waitFor(() => expect(mockEngine.stop).toHaveBeenCalled());
    await act(async () => {
      await new Promise((r) => setTimeout(r, 0));
    });
    expect(driver.destroy).not.toHaveBeenCalled();
    finish();
    await act(() => done);
    await flushAuthEvents();
    expect(driver.destroy).toHaveBeenCalledTimes(1);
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

  test('createBudget on the web, without an answer: says so in words for the owner', async () => {
    const client = fakeSupabase({ user: { id: 'u1', email: 'me@example.com' } });
    client.rpc.mockResolvedValue({ data: null, error: { message: `AbortError: ${NO_ANSWER}` } } as never);
    const out = await mount(client, null as never);
    await waitFor(() => expect(out.session.user?.id).toBe('u1'));
    await expect(out.session.createBudget('Home')).rejects.toThrow(new Error(NO_ANSWER));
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

describe('routing: unseeded budget', () => {
  test('a budget that was created but never seeded goes back to onboarding with its name prefilled', async () => {
    mockClient = null;
    mockDriver = testDeviceDb({ 'budget.id': 'b-half' }, async (db) => {
      await createSqliteRepository(db, 'b-half').upsert<Budget>('budgets', { name: 'Half done', baseCurrency: 'IQD' });
    });
    await renderRouter(routes(), { initialUrl: '/plan' });
    await waitFor(() => expect(screen).toHavePathname('/onboarding'));
    await fireEvent.press(await screen.findByLabelText('Continue'));
    expect(await screen.findByDisplayValue('Half done')).toBeTruthy();
  });
});

describe('routing: remote budget on a new device', () => {
  const member = { user: { id: 'u1', email: 'me@example.com' }, members: [{ budget_id: 'b-remote' }] };

  test('waits for the first sync instead of onboarding, then routes to Plan once the budget is pulled', async () => {
    mockClient = fakeSupabase(member);
    mockDriver = testDeviceDb();
    let finish!: () => void;
    mockEngine.syncNow = jest.fn(
      () =>
        new Promise((resolve) => {
          finish = async () => {
            await seededBudget('b-remote')(mockDriver.opened[0]);
            resolve({ status: 'idle', pushed: 0, pulled: 1 });
          };
        }),
    );
    await renderRouter(routes(), { initialUrl: '/' });
    expect(await screen.findByText('Downloading your budget…')).toBeTruthy();
    expect(screen).not.toHavePathname('/onboarding');
    await act(async () => finish());
    await waitFor(() => expect(screen).toHavePathname('/plan'));
    expect(screen.queryByText('Downloading your budget…')).toBeNull();
    expect(await getSetting(mockDriver.opened[0], 'budget.discovered')).toBe('0');
  });

  test('an offline first sync shows the retry screen; retry syncs again', async () => {
    mockClient = fakeSupabase(member);
    mockDriver = testDeviceDb();
    mockEngine.syncNow = jest
      .fn()
      .mockResolvedValueOnce({ status: 'offline', pushed: 0, pulled: 0 })
      .mockImplementation(pullBudget('b-remote'));
    await renderRouter(routes(), { initialUrl: '/' });
    expect(await screen.findByText("Can't reach the server to load your budget.")).toBeTruthy();
    expect(screen).not.toHavePathname('/onboarding');
    await fireEvent.press(screen.getByLabelText('Retry'));
    await waitFor(() => expect(screen).toHavePathname('/plan'));
  });

  test('a remote budget that really is unseeded goes to onboarding after the sync', async () => {
    mockClient = fakeSupabase(member);
    mockDriver = testDeviceDb();
    await renderRouter(routes(), { initialUrl: '/' });
    await waitFor(() => expect(screen).toHavePathname('/onboarding'));
  });
});

describe('web auth redirects (I5)', () => {
  test('webAppUrl keeps the GitHub Pages base path, with a trailing slash', () => {
    const { webAppUrl } = require('../../src/features/session');
    expect(webAppUrl('https://me.github.io', '/budget-app')).toBe('https://me.github.io/budget-app/');
    expect(webAppUrl('https://me.github.io', 'budget-app/')).toBe('https://me.github.io/budget-app/');
    expect(webAppUrl('http://localhost:8081', '')).toBe('http://localhost:8081/');
    expect(webAppUrl('http://localhost:8081', undefined)).toBe('http://localhost:8081/');
  });
});
