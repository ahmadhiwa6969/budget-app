// Signing out while a deletion can be undone, or is being undone.
import React from 'react';
import { act, render, waitFor } from '@testing-library/react-native';
import { memoryFolder } from '../../support/copyFolder';
import { phoneFiles } from '../../support/phoneFiles';
import { fakeSupabase, testDeviceDb } from '../../support/sessionFakes';

jest.mock('../../../src/platform/widgets', () => ({ widgetsAvailable: false, clearAll: jest.fn(async () => {}) }));
const mockPhone = phoneFiles();
const mockDisk = memoryFolder();
jest.mock('../../../src/platform/nativeFiles', () => ({ loadFileSystem: async () => mockPhone.fs, loadSharing: async () => ({}) }));
jest.mock('../../../src/platform/restoreCopies', () => ({
  ...jest.requireActual('../../../src/platform/restoreCopies'),
  documentsFolder: async () => mockDisk.folder,
}));

import { createServices, type Services } from '../../../src/data/services';
import { clearOutbox, createSqliteRepository, readOutbox } from '../../../src/data/sqliteRepository';
import type { Transaction } from '../../../src/domain/types';
import { SessionProvider, useSession, type Session } from '../../../src/features/session';
import { currentUndo, deleteWithUndo, endUndo, takeUndo } from '../../../src/features/undo/undoOffer';

let services: Services;
let id = '';
let live: () => Promise<number>;
const prepare = async (db: any) => {
  const repo = createSqliteRepository(db, 'b1');
  services = createServices(repo, () => 1000);
  await services.seedBudget('Home', ['Groceries']);
  const cash = await services.createAccount({ name: 'Cash', type: 'cash', currency: 'IQD', startingBalance: 0 });
  id = (await services.addTransaction({ accountId: cash.id, date: '2026-12-20', amount: -5_000 })).id;
  live = async () => (await repo.list<Transaction>('transactions')).filter((t) => t.id === id).length;
};
const sent = async (db: any) => clearOutbox(db, await readOutbox(db, 1e6));

async function mount() {
  const client = fakeSupabase({ user: { id: 'u1', email: 'me@example.com' } });
  const driver = testDeviceDb({ 'budget.id': 'b1', 'auth.userId': 'u1' }, prepare);
  const out = {} as { session: Session };
  const Probe = () => ((out.session = useSession()), null);
  await render(
    <SessionProvider client={client as never} deviceDb={driver}>
      <Probe />
    </SessionProvider>,
  );
  await waitFor(() => expect(out.session.budgetId).toBe('b1'));
  return { client, out, db: driver.opened[0] };
}
const flush = () => act(async () => void (await new Promise((r) => setTimeout(r, 20))));
const remove = () =>
  deleteWithUndo([id], async () => {
    const deletion = await services.deleteTransaction(id);
    return () => services.undoDeletion(deletion);
  });
afterEach(() => endUndo());

test('the offer ends at once, and none can be opened while the server is asked, for the budget goes right after', async () => {
  const { client, out, db } = await mount();
  await remove();
  await sent(db);
  expect(currentUndo()?.state).toBe('offered');
  let answer: () => void = () => {};
  const signOut = client.auth.signOut.getMockImplementation()!;
  client.auth.signOut.mockImplementationOnce(async () => {
    await new Promise<void>((yes) => (answer = yes));
    return signOut();
  });
  const leaving = out.session.signOut();
  await flush();
  expect(client.auth.signOut).toHaveBeenCalledTimes(1); // it hangs there
  expect(currentUndo()).toBeNull();
  expect(await takeUndo()).toBe(false);
  await deleteWithUndo(['x'], async () => async () => {});
  expect(currentUndo()).toBeNull();
  await act(async () => (answer(), await leaving));
  await deleteWithUndo(['y'], async () => async () => {}); // the next account has its own
  expect(currentUndo()?.state).toBe('offered');
});

test('an undo that is running is waited for, and counts as a change that was not sent', async () => {
  const { client, out, db } = await mount();
  let go: () => void = () => {};
  await deleteWithUndo([id], async () => {
    const deletion = await services.deleteTransaction(id);
    return async () => {
      await new Promise<void>((yes) => (go = yes));
      await services.undoDeletion(deletion);
    };
  });
  await sent(db);
  const undoing = takeUndo();
  const refusal = out.session.signOut().then(() => 'signed out', (e: Error) => e.message);
  await flush();
  expect(client.auth.signOut).not.toHaveBeenCalled();
  go();
  expect(await undoing).toBe(true);
  expect(await act(() => refusal)).toMatch("haven't synced");
  expect(client.auth.signOut).not.toHaveBeenCalled();
  expect(await live()).toBe(1);
  // Still signed in: the next deletion can be undone.
  await remove();
  expect(currentUndo()?.state).toBe('offered');
});
