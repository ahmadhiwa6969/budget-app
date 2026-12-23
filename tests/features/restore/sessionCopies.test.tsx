// What becomes of the copies made before a restore, and of a restored budget that isn't uploaded yet, when a session ends (Ruling 7).
import React from 'react';
import { act, render, waitFor } from '@testing-library/react-native';
import { Text } from 'react-native';
import { memoryFolder } from '../../support/copyFolder';
import { BUDGET } from '../../support/fullBudget';
import { fakeSupabase, testDeviceDb } from '../../support/sessionFakes';

jest.mock('../../../src/platform/widgets', () => ({ widgetsAvailable: false, clearAll: jest.fn(async () => {}) }));
let mockDisk = memoryFolder();
let mockIsFolderThere = true;
jest.mock('../../../src/platform/restoreCopies', () => ({
  ...jest.requireActual('../../../src/platform/restoreCopies'),
  documentsFolder: async () => {
    if (!mockIsFolderThere) throw new Error('no module');
    return mockDisk.folder;
  },
}));

import { readBudget, replaceBudget, sameBudget } from '../../../src/data/restore';
import { createServices } from '../../../src/data/services';
import { clearOutbox, createSqliteRepository, getSetting, readOutbox } from '../../../src/data/sqliteRepository';
import { readBackup } from '../../../src/domain/backup';
import { isRestoreUnsent } from '../../../src/features/restore/sessionCopies';
import { SessionProvider, useSession, type Session } from '../../../src/features/session';
import { listCopies } from '../../../src/platform/restoreCopies';

const NAME = 'before-restore-2026-12-19-08-30-00.json';
const ME = { id: 'u1', email: 'me@example.com' };
const OTHER = { id: 'u2', email: 'other@example.com' };
const mine = { 'budget.id': BUDGET, 'auth.userId': 'u1', 'auth.email': 'me@example.com' };
const budget = async (db: any) => {
  const s = createServices(createSqliteRepository(db, BUDGET), () => 1000);
  await s.seedBudget('Home', ['Groceries']);
  await s.createAccount({ name: 'Cash', type: 'cash', currency: 'IQD', startingBalance: 5_000 });
};
const sent = async (db: any) => {
  await budget(db);
  await clearOutbox(db, await readOutbox(db, 1e6));
};
const flush = () => act(async () => void (await new Promise((r) => setTimeout(r, 5))));
const copies = () => listCopies(mockDisk.folder).map((c) => c.name);

async function mount(client: any, driver: any) {
  const out = {} as { session: Session };
  function Probe() {
    out.session = useSession();
    return <Text>x</Text>;
  }
  const view = await render(
    <SessionProvider client={client} deviceDb={driver}>
      <Probe />
    </SessionProvider>,
  );
  await waitFor(() => expect(out.session.ready).toBe(true));
  await flush();
  return { out, close: () => view.unmount() };
}
/** The server ended it: nobody pressed Sign out. */
const ended = async (client: any) => {
  await act(async () => void (await client.auth.signOut()));
  await flush();
};

beforeEach(() => {
  mockDisk = memoryFolder({ [NAME]: 'old', 'notes.txt': 'not ours' });
  mockIsFolderThere = true;
});

test('signing out by choice deletes them, and nothing else in the folder', async () => {
  const { out } = await mount(fakeSupabase({ user: ME }), testDeviceDb(mine, sent));
  await act(() => out.session.signOut());
  await flush();
  expect([...mockDisk.files.keys()]).toEqual(['notes.txt']);
});

test('signing out by choice with unsent changes deletes them too, and saves no new one', async () => {
  const client = fakeSupabase({ user: ME });
  // As Supabase may do it: the event arrives before signOut has returned.
  const signOut = client.auth.signOut.getMockImplementation()!;
  client.auth.signOut.mockImplementation(async () => {
    const r = await signOut();
    await new Promise((done) => setTimeout(done, 5));
    return r;
  });
  const { out } = await mount(client, testDeviceDb(mine, budget));
  await expect(out.session.signOut()).rejects.toThrow("haven't synced");
  expect(copies()).toEqual([NAME]);
  mockDisk.steps.length = 0;
  await act(() => out.session.signOut({ force: true }));
  await flush();
  expect(copies()).toEqual([]);
  expect(mockDisk.steps).not.toContain('write');
});

test('a session that ends on its own keeps them, and the same user finds them again', async () => {
  const client = fakeSupabase({ user: ME });
  const driver = testDeviceDb(mine, sent);
  const { out } = await mount(client, driver);
  await ended(client);
  expect(out.session.user).toBeNull();
  expect(copies()).toEqual([NAME]); // all was sent, so no new one
  // Whose they are: the user id that the phone's data already goes by.
  expect(await getSetting(driver.opened[0], 'auth.userId')).toBe('u1');
  client.auth.signInWithPassword.mockResolvedValueOnce({ data: { user: ME, session: { user: ME } }, error: null } as never);
  await act(() => out.session.signIn('me@example.com', 'x'));
  expect(out.session.user?.id).toBe('u1');
  expect(copies()).toEqual([NAME]);
});

test('with unsent changes the present budget is saved first, once for as long as nobody signs in', async () => {
  const client = fakeSupabase({ user: ME });
  const driver = testDeviceDb(mine, budget);
  const { out, close } = await mount(client, driver);
  const db = driver.opened[0];
  await ended(client);
  await waitFor(() => expect(copies()).toHaveLength(2));
  const saved = (await readBackup(mockDisk.files.get(copies()[0])!)).rows;
  expect(sameBudget(saved, await readBudget(db, BUDGET))).toBe(true);
  expect(saved.accounts).toHaveLength(1);
  // Nothing about it is shown.
  expect(out.session).toMatchObject({ user: null, budgetId: null, error: null, accountConflict: null });
  await close();
  // The app is opened again, still without a sign-in.
  driver.open.mockResolvedValue(db);
  const again = await mount(fakeSupabase({ user: null }), driver);
  await flush();
  expect(copies()).toHaveLength(2);
  await again.close();
  // Signed in, and out on its own once more.
  const third = fakeSupabase({ user: ME });
  await mount(third, driver);
  expect(copies()).toHaveLength(2);
  await ended(third);
  await waitFor(() => expect(copies()).toHaveLength(3));
});

test('a login that is found expired when the app opens counts as one that ended on its own', async () => {
  await mount(fakeSupabase({ user: null }), testDeviceDb(mine, budget));
  await waitFor(() => expect(copies()).toHaveLength(2));
});

test('a copy that cannot be saved does not hold up the end of the session', async () => {
  const warn = jest.spyOn(console, 'warn').mockImplementation(() => {});
  const client = fakeSupabase({ user: ME });
  const { out } = await mount(client, testDeviceDb(mine, budget));
  mockDisk.failAt(2);
  await ended(client);
  mockDisk.failAt(Infinity);
  expect(out.session).toMatchObject({ user: null, error: null });
  expect(copies()).toEqual([NAME]);
  expect(warn.mock.calls).toEqual([['The unsent budget could not be saved as a copy.']]);
  warn.mockRestore();
});

test('another user who signs in: they are deleted', async () => {
  const { out } = await mount(fakeSupabase({ user: OTHER }), testDeviceDb(mine, sent));
  await waitFor(() => expect(out.session.user?.id).toBe('u2'));
  expect(copies()).toEqual([]);
});

test('another user, while unsent changes wait: they stay until that user chooses Erase', async () => {
  const driver = testDeviceDb(mine, budget);
  const { out } = await mount(fakeSupabase({ user: OTHER }), driver);
  expect(out.session.accountConflict).not.toBeNull();
  expect(copies()).toEqual([NAME]);
  await act(() => out.session.eraseAndContinue());
  expect(copies()).toEqual([]);

  mockDisk = memoryFolder({ [NAME]: 'old' });
  const second = await mount(fakeSupabase({ user: OTHER }), testDeviceDb(mine, budget));
  await act(() => second.out.session.cancelAccountSwitch());
  await flush();
  expect(copies()).toContain(NAME);
});

test('copies that no database on the phone knows are nobody’s: the first user to sign in never gets them', async () => {
  await mount(fakeSupabase({ user: OTHER }), testDeviceDb());
  await waitFor(() => expect(copies()).toEqual([]));
});

test('one that cannot be deleted: the sign-out says so without naming it, and Retry deletes it', async () => {
  const driver = testDeviceDb(mine, sent);
  const { out } = await mount(fakeSupabase({ user: ME }), driver);
  const remove = mockDisk.folder.delete;
  mockDisk.folder.delete = () => {
    throw new Error('busy');
  };
  await act(() => out.session.signOut());
  await flush();
  expect(out.session.error).toBe("Some data couldn't be deleted from this phone. Try again.");
  expect(driver.destroy).toHaveBeenCalled(); // the rest is gone all the same
  mockDisk.folder.delete = remove;
  await act(() => out.session.retrySession());
  expect(out.session.error).toBeNull();
  expect(copies()).toEqual([]);
});

test('a phone without the folder still signs out', async () => {
  mockIsFolderThere = false;
  const { out } = await mount(fakeSupabase({ user: ME }), testDeviceDb(mine, sent));
  await act(() => out.session.signOut());
  await flush();
  expect(out.session).toMatchObject({ user: null, error: null });
});

test('knows a restored budget that is not uploaded completely from other unsent changes', async () => {
  const db = await testDeviceDb({}, budget).open();
  expect(await isRestoreUnsent(db, BUDGET)).toBe(false); // new, nothing sent yet
  const rows = await readBudget(db, BUDGET);
  await replaceBudget(db, BUDGET, rows, rows);
  expect(await isRestoreUnsent(db, BUDGET)).toBe(true);
  const waiting = await readOutbox(db, 1e6);
  await clearOutbox(db, waiting.slice(0, -1));
  expect(await isRestoreUnsent(db, BUDGET)).toBe(true);
  await clearOutbox(db, waiting);
  expect(await isRestoreUnsent(db, BUDGET)).toBe(false);
  await createServices(createSqliteRepository(db, BUDGET), () => 1000).createAccount({ name: 'New', type: 'cash', currency: 'IQD', startingBalance: 1 });
  expect(await isRestoreUnsent(db, BUDGET)).toBe(false);
});
