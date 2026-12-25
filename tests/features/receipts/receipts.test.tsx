// The photos in the running app: when they are sent, what the hooks say, and what becomes of them when a session ends (Ruling 8).
import React from 'react';
import { act, fireEvent, render, screen, waitFor } from '@testing-library/react-native';
import { Text } from 'react-native';
import { BUDGET } from '../../support/fullBudget';
import { phoneFiles } from '../../support/phoneFiles';
import { fakeSupabase, testDeviceDb } from '../../support/sessionFakes';

let mockPhone = phoneFiles();
jest.mock('../../../src/platform/nativeFiles', () => ({ loadFileSystem: async () => mockPhone.fs, loadSharing: async () => ({}) }));
jest.mock('../../../src/platform/widgets', () => ({ widgetsAvailable: false, clearAll: jest.fn(async () => {}) }));
jest.mock('../../../src/platform/fx', () => ({ fetchLiveRates: jest.fn(async () => ({})) }));
/** The engine: a test says how each run ends. */
let mockEngine: any;
jest.mock('../../../src/data/sync/syncEngine', () => ({
  ...jest.requireActual('../../../src/data/sync/syncEngine'),
  createSyncEngine: jest.fn(() => mockEngine),
  supabaseRemote: jest.fn(() => ({})),
}));
/** The pictures on the server. */
let mockServer: any;
jest.mock('../../../src/data/receiptRemote', () => ({
  ...jest.requireActual('../../../src/data/receiptRemote'),
  supabaseReceipts: jest.fn(() => mockServer),
}));

import { RemoteError, supabaseReceipts } from '../../../src/data/receiptRemote';
import { createReceiptServices } from '../../../src/data/receiptServices';
import { createServices } from '../../../src/data/services';
import { clearOutbox, createSqliteRepository, readOutbox, setSetting } from '../../../src/data/sqliteRepository';
import { DataProvider, useDataReady } from '../../../src/features/data';
import { type ReceiptPhoto, useReceiptActions, useReceiptPicture, useReceipts } from '../../../src/features/receipts/useReceipts';
import { PHOTOS_LEFT } from '../../../src/features/restore/sessionCopies';
import { SessionError } from '../../../src/features/SessionError';
import { openReceiptFiles } from '../../../src/platform/receiptFiles';
import { type Session, SessionProvider, UnsyncedChangesError, useSession } from '../../../src/features/session';

const ID = '01900000-0000-7000-8000-000000000001';
const JPEG = new Uint8Array([0xff, 0xd8, 0xff, 1]);
const ME = { id: 'u1', email: 'me@example.com' };
const OTHER = { id: 'u2', email: 'other@example.com' };
const mine = { 'budget.id': BUDGET, 'auth.userId': 'u1', 'auth.email': 'me@example.com' };
let payment = '';
const allSent = async (db: any) => clearOutbox(db, await readOutbox(db, 1e6));
const budget = async (db: any) => {
  const s = createServices(createSqliteRepository(db, BUDGET), () => 1000);
  await s.seedBudget('Home', ['Groceries']);
  const cash = await s.createAccount({ name: 'Cash', type: 'cash', currency: 'IQD', startingBalance: 5_000 });
  payment = (await s.addTransaction({ accountId: cash.id, date: '2026-12-01', amount: -5 })).id;
  await setSetting(db, 'sync.budgetCreated', '1');
  await allSent(db);
};
/** A photo that was added before the app was opened, and isn't uploaded. */
const withPhoto = async (db: any) => {
  await budget(db);
  await createReceiptServices(createSqliteRepository(db, BUDGET)).addReceipt({ id: ID, transactionId: payment, size: 4, width: 3, height: 4 });
  await allSent(db);
  await (await openReceiptFiles(BUDGET)()).save(ID, JPEG, 'waiting');
};
const files = () => mockPhone.names().filter((n) => n.includes('/receipts/'));

type Out = { session: Session; photos: ReceiptPhoto[] | null; actions: ReturnType<typeof useReceiptActions>; picture: ReturnType<typeof useReceiptPicture> };
function Loaded({ out, showing }: { out: Partial<Out>; showing: string }) {
  out.photos = useReceipts(payment);
  out.actions = useReceiptActions();
  out.picture = useReceiptPicture(showing);
  return <Text>ready</Text>;
}
function Probe(p: { out: Partial<Out>; showing: string }) {
  p.out.session = useSession();
  if (p.out.session.error) return <SessionError />;
  return useDataReady() ? <Loaded {...p} /> : <Text>not ready</Text>;
}
async function mount(client: any, driver: any, showing = ID) {
  const out: Partial<Out> = {};
  const view = await render(
    <SessionProvider client={client} deviceDb={driver}>
      <DataProvider>
        <Probe out={out} showing={showing} />
      </DataProvider>
    </SessionProvider>,
  );
  return { out: out as Out, view };
}
const flush = (ms = 20) => act(async () => void (await new Promise((r) => setTimeout(r, ms))));
const syncEnds = async (status: string) => {
  await act(async () => {
    mockEngine.set('syncing');
    mockEngine.set(status);
  });
  await flush();
};

beforeEach(() => {
  mockPhone = phoneFiles();
  const listeners = new Set<(s: string) => void>();
  mockEngine = {
    status: 'idle',
    lastSyncedAt: null,
    syncNow: jest.fn(async () => ({ status: 'idle', pushed: 0, pulled: 0 })),
    start: jest.fn(),
    stop: jest.fn(),
    status$: { subscribe: (cb: (s: string) => void) => (listeners.add(cb), cb(mockEngine.status), () => listeners.delete(cb)) },
    set(s: string) {
      mockEngine.status = s;
      for (const cb of [...listeners]) cb(s);
    },
  };
  mockServer = { upload: jest.fn(async () => {}), download: jest.fn(async () => null), remove: jest.fn(async () => {}) };
});

test('a photo is sent when a sync run has ended, not without a connection', async () => {
  const { out } = await mount(fakeSupabase({ user: ME }), testDeviceDb(mine, budget));
  await screen.findByText('ready');
  await act(async () => void (await out.actions.add({ transactionId: payment, bytes: JPEG, width: 3, height: 4 })));
  await waitFor(() => expect(out.photos).toMatchObject([{ transactionId: payment, upload: 'waiting' }]));
  await syncEnds('offline');
  expect(mockServer.upload).not.toHaveBeenCalled();
  await syncEnds('error'); // the rows have a problem; the pictures needn't wait for it
  expect(mockServer.upload).toHaveBeenCalledWith(out.photos![0].id, JPEG, expect.any(AbortSignal));
  await waitFor(() => expect(out.photos![0].upload).toBeNull());
  expect(supabaseReceipts).toHaveBeenLastCalledWith(expect.anything(), BUDGET, 'u1');
});

test('back online, what waits goes at once', async () => {
  await mount(fakeSupabase({ user: ME }), testDeviceDb(mine, withPhoto));
  await screen.findByText('ready');
  mockServer.upload.mockRejectedValueOnce(new RemoteError('offline'));
  await syncEnds('idle');
  await syncEnds('idle');
  expect(mockServer.upload).toHaveBeenCalledTimes(1);
  await syncEnds('offline');
  await syncEnds('idle');
  expect(mockServer.upload).toHaveBeenCalledTimes(2);
});

test('refused: the hook says so, and a retry sends it', async () => {
  const { out } = await mount(fakeSupabase({ user: ME }), testDeviceDb(mine, withPhoto));
  await screen.findByText('ready');
  mockServer.upload.mockRejectedValueOnce(new RemoteError('refused'));
  await syncEnds('idle');
  await waitFor(() => expect(out.photos).toMatchObject([{ id: ID, upload: 'refused' }]));
  await act(() => out.actions.retry(ID));
  await waitFor(() => expect(out.photos).toMatchObject([{ id: ID, upload: null }]));
});

test('removing and undoing show at once', async () => {
  const { out } = await mount(fakeSupabase({ user: ME }), testDeviceDb(mine, withPhoto));
  await waitFor(() => expect(out.photos).toHaveLength(1));
  await act(() => out.actions.remove(ID));
  await waitFor(() => expect(out.photos).toEqual([]));
  await act(() => out.actions.undoRemove(ID));
  await waitFor(() => expect(out.photos).toHaveLength(1));
});

test('a picture: from the phone, or missing and found when asked for again', async () => {
  const { out } = await mount(fakeSupabase({ user: ME }), testDeviceDb(mine, withPhoto));
  await waitFor(() => expect(out.picture.picture).toMatchObject({ state: 'ready' }));
  await screen.unmount();
  const gone = ID.replace(/1$/, '2');
  const { out: other } = await mount(fakeSupabase({ user: ME }), testDeviceDb(mine, budget), gone);
  await waitFor(() => expect(other.picture.picture).toEqual({ state: 'missing' }));
  mockServer.download.mockResolvedValue(JPEG);
  const now = Date.now();
  const clock = jest.spyOn(Date, 'now').mockReturnValue(now + 60_000);
  await act(async () => other.picture.retry());
  await waitFor(() => expect(other.picture.picture).toMatchObject({ state: 'ready' }));
  clock.mockRestore();
});

test('without an account the photo says that it is only on this phone', async () => {
  const { out } = await mount(null, testDeviceDb({ 'budget.id': BUDGET }, withPhoto));
  await waitFor(() => expect(out.photos).toMatchObject([{ id: ID, upload: 'phone-only' }]));
});

describe('the end of a session', () => {
  test('signing out sends what waits first, then deletes every picture', async () => {
    const { out } = await mount(fakeSupabase({ user: ME }), testDeviceDb(mine, withPhoto));
    await screen.findByText('ready');
    await act(() => out.session.signOut());
    await flush();
    expect(mockServer.upload).toHaveBeenCalledTimes(1);
    expect(out.session.user).toBeNull();
    expect(files()).toEqual([]);
  });

  test('with photos that can’t be sent it refuses, says how many, and goes on; by force it deletes them', async () => {
    const client = fakeSupabase({ user: ME });
    const { out } = await mount(client, testDeviceDb(mine, withPhoto));
    await screen.findByText('ready');
    mockServer.upload.mockRejectedValue(new RemoteError('offline'));
    const refusal = await out.session.signOut().catch((e) => e);
    expect(refusal).toBeInstanceOf(UnsyncedChangesError);
    expect(refusal).toMatchObject({ photos: 1, hasChanges: false });
    expect(client.auth.signOut).not.toHaveBeenCalled();
    expect(files()).toHaveLength(1);
    mockServer.upload.mockResolvedValue(undefined);
    await syncEnds('offline');
    await syncEnds('idle'); // still signed in: the photos go on
    expect(files()).toEqual([`/documents/receipts/${BUDGET}_${ID}.jpg`]);
    mockPhone.put(`/documents/receipts/${BUDGET}_${ID}.waiting.jpg`, 'x');
    await act(() => out.session.signOut({ force: true }));
    await flush();
    expect(files()).toEqual([]);
  });

  test('a server that never answers does not hold a sign-out for ever', async () => {
    const { out } = await mount(fakeSupabase({ user: ME }), testDeviceDb(mine, withPhoto));
    await screen.findByText('ready');
    mockServer.upload.mockImplementation(
      (_id: string, _bytes: Uint8Array, stop: AbortSignal) => new Promise((_, reject) => stop.addEventListener('abort', () => reject(new RemoteError('offline')))),
    );
    jest.useFakeTimers({ doNotFake: ['setImmediate', 'nextTick', 'queueMicrotask'] });
    const refusal = out.session.signOut().catch((e) => e);
    await jest.advanceTimersByTimeAsync(20_000);
    jest.useRealTimers();
    expect((await refusal).photos).toBe(1);
  });

  /** The folder is there, but can't be read. */
  const breakFolder = () => jest.spyOn((mockPhone.fs as any).Directory.prototype, 'list').mockImplementation(() => {
    throw new Error('EIO');
  });

  test('photos that can’t be counted are not taken for none: signing out asks, and goes on by force', async () => {
    const client = fakeSupabase({ user: ME });
    const { out } = await mount(client, testDeviceDb(mine, withPhoto));
    await screen.findByText('ready');
    const broken = breakFolder();
    const refusal = await out.session.signOut().catch((e) => e);
    expect(refusal).toMatchObject({ name: 'UnsyncedChangesError', photos: null, hasChanges: false });
    expect(client.auth.signOut).not.toHaveBeenCalled();
    broken.mockRestore();
    expect(files()).toHaveLength(1);
    await act(() => out.session.signOut({ force: true }));
    await flush();
    expect([out.session.user, files()]).toEqual([null, []]);
  });

  test('nor when another account signs in: nothing is erased without an answer', async () => {
    const driver = testDeviceDb(mine, withPhoto);
    await driver.open(); // the files of the seed are written before the folder breaks
    driver.open.mockResolvedValueOnce(driver.opened[0]);
    const broken = breakFolder();
    const { out } = await mount(fakeSupabase({ user: OTHER }), driver);
    await waitFor(() => expect(out.session.accountConflict).toEqual({ oldAccount: 'me@example.com', photos: null, hasChanges: false }));
    expect(driver.destroy).not.toHaveBeenCalled();
    broken.mockRestore();
    expect(files()).toHaveLength(1);
    await act(() => out.session.eraseAndContinue());
    await flush();
    expect(files()).toEqual([]);
  });

  test('an ended session keeps the pictures, and the same account finds them again', async () => {
    const client = fakeSupabase({ user: ME });
    const { out } = await mount(client, testDeviceDb(mine, withPhoto));
    await screen.findByText('ready');
    await act(async () => void (await client.auth.signOut()));
    await flush();
    expect(out.session.user).toBeNull();
    expect(files()).toHaveLength(1);
    client.auth.signInWithPassword.mockResolvedValue({ data: { user: ME, session: { user: ME } }, error: null });
    await act(() => out.session.signIn(ME.email, 'x'));
    await waitFor(() => expect(out.picture.picture).toMatchObject({ state: 'ready' }));
    await syncEnds('idle');
    expect(mockServer.upload).toHaveBeenCalledTimes(1);
  });

  test('another account is asked before unsent photos go, though all rows were sent', async () => {
    const driver = testDeviceDb(mine, withPhoto);
    const { out } = await mount(fakeSupabase({ user: OTHER }), driver);
    await waitFor(() => expect(out.session.accountConflict).toEqual({ oldAccount: 'me@example.com', photos: 1, hasChanges: false }));
    expect(files()).toHaveLength(1);
    await act(() => out.session.eraseAndContinue());
    await flush();
    expect(files()).toEqual([]);
    expect(out.session.user?.id).toBe('u2');
  });

  test('pictures that were left behind with no account are deleted at the next sign-in', async () => {
    mockPhone.put(`/documents/receipts/${BUDGET}_${ID}.jpg`, 'x');
    const { out } = await mount(fakeSupabase({ user: OTHER }), testDeviceDb());
    await waitFor(() => expect(out.session.user?.id).toBe('u2'));
    expect(files()).toEqual([]);
  });

  describe('a folder of pictures that can never be read or deleted', () => {
    const breakPictures = () => {
      const proto = (mockPhone.fs as any).Directory.prototype;
      const { list } = proto;
      return jest.spyOn(proto, 'list').mockImplementation(function (this: { path: string }) {
        if (this.path.endsWith('/receipts')) throw new Error('EIO');
        return list.call(this);
      });
    };
    const LEFT = "Some data couldn't be deleted from this phone. Try again.";
    const again = async (out: Out) => {
      await act(() => out.session.retrySession());
      await flush();
    };

    test('does not keep the owner out: after three tries they may go on, and sign in', async () => {
      const client = fakeSupabase({ user: ME });
      const { out } = await mount(client, testDeviceDb(mine, budget));
      await screen.findByText('ready');
      mockPhone.put(`/documents/receipts/${BUDGET}_${ID}.waiting.jpg`, 'x');
      breakPictures();
      await act(() => out.session.signOut({ force: true }));
      await flush();
      expect(out.session).toMatchObject({ error: LEFT, canLeavePhotos: false });
      await again(out);
      expect(out.session).toMatchObject({ error: LEFT, canLeavePhotos: false });
      await again(out);
      expect(out.session).toMatchObject({ error: PHOTOS_LEFT, canLeavePhotos: true });
      await again(out); // trying once more is still possible
      expect(out.session).toMatchObject({ error: PHOTOS_LEFT, canLeavePhotos: true });
      expect(screen.getByText(PHOTOS_LEFT)).toBeTruthy();
      await fireEvent.press(screen.getByRole('button', { name: 'Go on' }));
      await flush();
      expect(out.session).toMatchObject({ user: null, error: null, canLeavePhotos: false });
      // Another account: the pictures are neither shown nor sent.
      client.auth.signInWithPassword.mockResolvedValue({ data: { user: OTHER, session: { user: OTHER } }, error: null } as never);
      await act(() => out.session.signIn(OTHER.email, 'x'));
      await flush();
      expect(out.session).toMatchObject({ user: { id: 'u2' }, error: null });
      jest.restoreAllMocks();
      expect(files()).toHaveLength(1);
      await act(() => out.session.createBudget('Other'));
      await screen.findByText('ready');
      await syncEnds('idle');
      expect(out.photos).toEqual([]);
      expect(out.picture.picture).toEqual({ state: 'missing' });
      expect(mockServer.upload).not.toHaveBeenCalled();
      expect(files()).toHaveLength(1);
    });

    test('going on counts for one sign-out: the next account is told again', async () => {
      const client = fakeSupabase({ user: ME });
      const { out } = await mount(client, testDeviceDb(mine, budget));
      await screen.findByText('ready');
      mockPhone.put(`/documents/receipts/${BUDGET}_${ID}.jpg`, 'x');
      breakPictures();
      await act(() => out.session.signOut({ force: true }));
      await flush();
      await again(out);
      await again(out);
      expect(out.session.canLeavePhotos).toBe(true);
      await act(() => out.session.leavePhotos());
      await flush();
      client.auth.signInWithPassword.mockResolvedValue({ data: { user: OTHER, session: { user: OTHER } }, error: null } as never);
      await act(() => out.session.signIn(OTHER.email, 'x'));
      await flush();
      expect(out.session).toMatchObject({ user: { id: 'u2' }, error: null });
      await act(() => out.session.signOut({ force: true }));
      await flush();
      expect(out.session).toMatchObject({ error: LEFT, canLeavePhotos: false });
    });

    test('other data that stays is never waved through', async () => {
      const { out } = await mount(fakeSupabase({ user: ME }), testDeviceDb(mine, budget));
      await screen.findByText('ready');
      breakPictures();
      mockPhone.put('/cache/budget-2026-12-19.json', 'x');
      mockPhone.state.isDeleteBroken = true;
      await act(() => out.session.signOut({ force: true }));
      for (let i = 0; i < 5; i++) await again(out);
      expect(out.session).toMatchObject({ error: LEFT, canLeavePhotos: false });
      await act(() => out.session.leavePhotos());
      expect(out.session.error).toBe(LEFT);
      jest.restoreAllMocks();
    });
  });
});
