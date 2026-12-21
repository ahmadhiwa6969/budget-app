import fs from 'fs';
import React from 'react';
import { BackHandler } from 'react-native';
import { act, fireEvent, render, screen, waitFor } from '@testing-library/react-native';
import type { ImportResult } from '../../src/data/importServices';
import type { Repository } from '../../src/data/repository';
import type { Services } from '../../src/data/services';
import type { Account, RateEntry, Transaction } from '../../src/domain/types';
import { DataProvider, useDataReady, useRepo, useServices } from '../../src/features/data';
import { ImportScreen } from '../../src/features/import/ImportScreen';
import { SYNC_FIRST_OFFLINE, syncBeforeImport } from '../../src/features/import/syncFirst';
import { SessionProvider } from '../../src/features/session';
import { pickFile } from '../../src/platform/pickFile';
import { testDeviceDb } from '../support/sessionFakes';

jest.mock('../../src/platform/fx', () => ({ fetchLiveRates: jest.fn(async () => ({})) }));
jest.mock('../../src/platform/pickFile', () => ({ ...jest.requireActual('../../src/platform/pickFile'), pickFile: jest.fn() }));

const mockPush = jest.fn();
const mockBack = jest.fn();
jest.mock('expo-router', () => ({
  ...jest.requireActual('expo-router'),
  useRouter: () => ({ push: mockPush, back: mockBack, navigate: jest.fn(), replace: jest.fn() }),
}));

type Sync = { enabled: boolean; status: string; lastSyncedAt: string | null; syncNow: jest.Mock };
const LOCAL_ONLY: Sync = { enabled: false, status: 'idle', lastSyncedAt: null, syncNow: jest.fn() };
let mockSync: Sync = LOCAL_ONLY;
jest.mock('../../src/features/data', () => ({
  ...jest.requireActual('../../src/features/data'),
  useSyncStatus: () => mockSync,
}));

const fixture = (name: string) => new Uint8Array(fs.readFileSync(`tests/fixtures/moneylover/${name}`));
const pickBytes = (bytes: Uint8Array, name = 'export.csv') => (pickFile as jest.Mock).mockResolvedValue({ name, bytes });

type Out = { services?: Services; repo?: Repository; setShow?: (v: boolean) => void };
function Probe({ out }: { out: Out }) {
  return useDataReady() ? <Inner out={out} /> : null;
}
function Inner({ out }: { out: Out }) {
  out.services = useServices();
  out.repo = useRepo();
  const [show, setShow] = React.useState(false);
  out.setShow = setShow;
  return show ? <ImportScreen /> : null;
}

/** Budget "Home" with Groceries and a Cash account (IQD, starting balance 100,000), as in the service tests. */
async function mount() {
  const out: Out = {};
  await render(
    <SessionProvider client={null} deviceDb={testDeviceDb({ 'budget.id': 'b1' })}>
      <DataProvider>
        <Probe out={out} />
      </DataProvider>
    </SessionProvider>,
  );
  await waitFor(() => expect(out.services).toBeDefined());
  const { services } = out as Required<Out>;
  await act(async () => {
    await services.seedBudget('Home', ['Groceries']);
    await services.createAccount({ name: 'Cash', type: 'cash', currency: 'IQD', startingBalance: 100_000 });
  });
  await act(async () => out.setShow!(true));
  await screen.findByRole('button', { name: 'Choose a Money Lover CSV' });
  return out as Required<Out>;
}

const press = (name: string | RegExp) => fireEvent.press(screen.getByRole('button', { name }));
const choose = async () => {
  await press('Choose a Money Lover CSV');
  return screen.findByTestId('import-preview');
};
const toCategories = async () => {
  await choose();
  await press('Continue');
  await screen.findByTestId('import-wallets');
  await press('Continue');
  return screen.findByTestId('import-categories');
};

function deferred<T>() {
  let resolve!: (v: T) => void;
  const promise = new Promise<T>((r) => (resolve = r));
  return { promise, resolve };
}

/**
 * Tracks the live hardwareBackPress handlers; the returned press() runs them newest first, as
 * React Native does, and says whether one handled it.
 */
function trackHardwareBack() {
  type Handler = Parameters<typeof BackHandler.addEventListener>[1];
  const live: Handler[] = [];
  const original = BackHandler.addEventListener.bind(BackHandler);
  jest.spyOn(BackHandler, 'addEventListener').mockImplementation((event, handler) => {
    const sub = original(event, handler);
    if (event === 'hardwareBackPress') live.push(handler);
    return {
      remove: () => {
        const i = live.indexOf(handler);
        if (i >= 0) live.splice(i, 1);
        sub.remove();
      },
    };
  });
  return async () => {
    let handled = false;
    await act(async () => {
      for (const h of [...live].reverse()) if (h({} as never)) return void (handled = true);
    });
    return handled;
  };
}

beforeEach(() => {
  jest.clearAllMocks();
  mockSync = LOCAL_ONLY;
  pickBytes(fixture('semicolon-dmy.csv'), 'semicolon-dmy.csv');
});
afterEach(() => jest.restoreAllMocks());

describe('import screen', () => {
  test('preview shows counts, range, wallets and bad rows with line numbers', async () => {
    await mount();
    const p = await choose();
    expect(p).toHaveTextContent('semicolon-dmy.csv', { exact: false });
    expect(p).toHaveTextContent('8 rows read · 6 to import', { exact: false });
    expect(p).toHaveTextContent('5 Dec 2026 – 17 Dec 2026', { exact: false });
    expect(p).toHaveTextContent('Cash · IQD · 4 rows · IQD 75,000', { exact: false });
    expect(p).toHaveTextContent('FIB · IQD · 2 rows · IQD 1,300,000', { exact: false });
    expect(p).not.toHaveTextContent('Read as Arabic (Windows) text', { exact: false });
    const bad = screen.getByTestId('import-bad-rows');
    expect(bad).toHaveTextContent('2 bad rows will be skipped', { exact: false });
    expect(bad).toHaveTextContent('Line 7: unreadable date "31/02/2026"', { exact: false });
    expect(bad).toHaveTextContent('Line 8:', { exact: false });
  });

  test('a file that is not UTF-8 says it was read as Arabic (Windows) text', async () => {
    // "نقد" in Windows-1256 is not valid UTF-8.
    const head = Array.from(Buffer.from('Date;Amount;Note\n05/12/2026;-1000;'));
    pickBytes(new Uint8Array([...head, 0xe4, 0xde, 0xcf, 0x0a]));
    await mount();
    const p = await choose();
    expect(p).toHaveTextContent('Read as Arabic (Windows) text', { exact: false });
    expect(p).toHaveTextContent('Money Lover · IQD · 1 row · IQD −1,000', { exact: false });
  });

  test('more than 50 bad rows lists 50, then "and N more"', async () => {
    const lines = ['Date;Amount', '05/12/2026;-1000', ...Array.from({ length: 53 }, (_, i) => `05/12/2026;x${i}`)];
    pickBytes(new Uint8Array(Buffer.from(lines.join('\n'))));
    await mount();
    await choose();
    const bad = screen.getByTestId('import-bad-rows');
    expect(bad).toHaveTextContent('53 bad rows will be skipped', { exact: false });
    expect(bad).toHaveTextContent('Line 52:', { exact: false });
    expect(bad).not.toHaveTextContent('Line 53:', { exact: false });
    expect(bad).toHaveTextContent('and 3 more', { exact: false });
  });

  test('wallet and category steps show the suggested mapping and allow changes', async () => {
    await mount();
    await choose();
    await press('Continue');
    await screen.findByTestId('import-wallets');
    expect(screen.getByRole('button', { name: 'Cash, Cash (existing)' })).toBeTruthy();
    expect(screen.getByRole('button', { name: 'FIB, Create new account' })).toBeTruthy();
    // FIB → the existing Cash account, then back to a new account.
    await press('FIB, Create new account');
    await press('Cash');
    expect(screen.getByRole('button', { name: 'FIB, Cash (existing)' })).toBeTruthy();
    await press('FIB, Cash (existing)');
    await press('Create new account');
    expect(screen.getByRole('button', { name: 'FIB, Create new account' })).toBeTruthy();

    await press('Continue');
    await screen.findByTestId('import-categories');
    expect(screen.getByRole('button', { name: 'Food & Beverage, Create "Food & Beverage" in Imported' })).toBeTruthy();
    expect(screen.getByRole('button', { name: 'Salary, Ready to Assign' })).toBeTruthy();
    await press('Food & Beverage, Create "Food & Beverage" in Imported');
    await screen.findByTestId('category-picker');
    await fireEvent.changeText(screen.getByLabelText('Search categories'), 'Groc');
    await press('Groceries');
    expect(screen.getByRole('button', { name: 'Food & Beverage, Groceries' })).toBeTruthy();
    // And back to a new category.
    await press('Food & Beverage, Groceries');
    await press('Create "Food & Beverage" in Imported');
    expect(screen.getByRole('button', { name: 'Food & Beverage, Create "Food & Beverage" in Imported' })).toBeTruthy();

    expect(screen.getByLabelText('Keep my current balances').props.value).toBe(true);
    await fireEvent(screen.getByLabelText('Keep my current balances'), 'valueChange', false);
    expect(screen.getByLabelText('Keep my current balances').props.value).toBe(false);
  });

  test('back steps through the wizard, then leaves', async () => {
    await mount();
    await choose();
    await press('Continue');
    await screen.findByTestId('import-wallets');
    await press('Back');
    expect(await screen.findByTestId('import-preview')).toBeTruthy();
    await press('Back');
    expect(await screen.findByRole('button', { name: 'Choose a Money Lover CSV' })).toBeTruthy();
    expect(mockBack).not.toHaveBeenCalled();
    await press('Back');
    expect(mockBack).toHaveBeenCalledTimes(1);
  });

  test('Android back on Preview, Wallets and Categories goes back one step; on Pick it leaves', async () => {
    const hardwareBack = trackHardwareBack();
    await mount();
    await toCategories();
    expect(await hardwareBack()).toBe(true);
    expect(await screen.findByTestId('import-wallets')).toBeTruthy();
    expect(await hardwareBack()).toBe(true);
    expect(await screen.findByTestId('import-preview')).toBeTruthy();
    expect(await hardwareBack()).toBe(true);
    expect(await screen.findByRole('button', { name: 'Choose a Money Lover CSV' })).toBeTruthy();
    expect(mockBack).not.toHaveBeenCalled();
    // On Pick the handler lets the system back leave the screen.
    expect(await hardwareBack()).toBe(false);
    expect(screen.getByRole('button', { name: 'Choose a Money Lover CSV' })).toBeTruthy();
  });

  test('import runs with progress and reports the result', async () => {
    const { repo } = await mount();
    await toCategories();
    await press('Import 6 transactions');
    const done = await screen.findByTestId('import-done');
    expect(done).toHaveTextContent('Imported 6 transactions (2 bad rows skipped, 0 already imported).', { exact: false });
    expect(done).toHaveTextContent(
      "Ready to Assign now includes this month's imported spending, which was never budgeted. Assign it or cover it as usual.", { exact: false }
    );
    const rows = await repo.list<Transaction>('transactions');
    expect(rows.filter((t) => t.name === 'Balance adjustment before import')).toHaveLength(1);
    expect((await repo.list<Account>('accounts')).map((a) => a.name).sort()).toEqual(['Cash', 'FIB']);

    await press('Search imported');
    expect(mockPush).toHaveBeenCalledWith({ pathname: '/search', params: { from: '2026-12-05', to: '2026-12-17' } });
    await press('Done');
    expect(mockBack).toHaveBeenCalledTimes(1);
  });

  test('while importing, progress shows and both back controls are disabled', async () => {
    const hardwareBack = trackHardwareBack();
    const { services } = await mount();
    const gate = deferred<ImportResult>();
    let progress: ((w: number, t: number) => void) | undefined;
    jest.spyOn(services, 'runImport').mockImplementation(async (_f, _m, opts) => {
      progress = opts?.onProgress;
      return gate.promise;
    });
    await toCategories();
    await press('Import 6 transactions');
    const p = await screen.findByTestId('import-progress');
    expect(p).toHaveTextContent('Importing…', { exact: false });
    await act(async () => progress!(1500, 20000));
    expect(p).toHaveTextContent('Importing… 1,500 of 20,000', { exact: false });

    expect(screen.getByRole('button', { name: 'Back' })).toBeDisabled();
    expect(await hardwareBack()).toBe(true);
    expect(screen.getByTestId('import-progress')).toBeTruthy();

    await act(async () => gate.resolve({ imported: 6, alreadyImported: 0, bad: 2, adjustments: 1 }));
    expect(await screen.findByTestId('import-done')).toBeTruthy();
    expect(screen.getByRole('button', { name: 'Back' })).not.toBeDisabled();
  });

  test('an import error shows on the Importing step, and back returns to the mapping', async () => {
    const { services } = await mount();
    const stopped =
      'Import stopped after 500 of 1,000 rows. Run the import again with the same file to finish — nothing will be duplicated.';
    jest.spyOn(services, 'runImport').mockRejectedValue(new Error(stopped));
    await toCategories();
    await press('Import 6 transactions');
    const p = await screen.findByTestId('import-progress');
    expect(await screen.findByText(stopped)).toBeTruthy();
    expect(p).toHaveTextContent(stopped, { exact: false });
    await press('Back');
    expect(await screen.findByTestId('import-categories')).toBeTruthy();
  });

  test('re-importing the same file adds nothing', async () => {
    const out = await mount();
    await toCategories();
    await press('Import 6 transactions');
    await screen.findByTestId('import-done');
    const count = (await out.repo.list<Transaction>('transactions')).length;
    await act(async () => out.setShow(false));
    await act(async () => out.setShow(true));
    await toCategories();
    await press('Import 6 transactions');
    expect(await screen.findByTestId('import-done')).toHaveTextContent(
      'Imported 0 transactions (2 bad rows skipped, 6 already imported).', { exact: false }
    );
    expect((await out.repo.list<Transaction>('transactions')).length).toBe(count);
  });

  test('a file over 10 MB is refused', async () => {
    pickBytes(new Uint8Array(10 * 1024 * 1024 + 1));
    await mount();
    await press('Choose a Money Lover CSV');
    expect(await screen.findByText('This file is too big to import (over 10 MB).')).toBeTruthy();
    expect(screen.queryByTestId('import-preview')).toBeNull();
  });

  test('while a pick or read is in progress the button says "Reading file…" and is disabled', async () => {
    const gate = deferred<{ name: string; bytes: Uint8Array } | null>();
    (pickFile as jest.Mock).mockReturnValue(gate.promise);
    await mount();
    await press('Choose a Money Lover CSV');
    const busy = await screen.findByRole('button', { name: 'Reading file…' });
    expect(busy).toBeDisabled();
    expect(screen.queryByRole('button', { name: 'Choose a Money Lover CSV' })).toBeNull();
    await fireEvent.press(busy);
    expect(pickFile).toHaveBeenCalledTimes(1);
    await act(async () => gate.resolve({ name: 'semicolon-dmy.csv', bytes: fixture('semicolon-dmy.csv') }));
    expect(await screen.findByTestId('import-preview')).toBeTruthy();
    await press('Back');
    expect(screen.getByRole('button', { name: 'Choose a Money Lover CSV' })).not.toBeDisabled();
  });

  test('after a failed or cancelled pick the button is ready again', async () => {
    (pickFile as jest.Mock).mockRejectedValueOnce(new Error('Different document picking in progress')).mockResolvedValueOnce(null);
    await mount();
    await press('Choose a Money Lover CSV');
    expect(await screen.findByText('Different document picking in progress')).toBeTruthy();
    expect(screen.getByRole('button', { name: 'Choose a Money Lover CSV' })).not.toBeDisabled();
    await press('Choose a Money Lover CSV');
    await waitFor(() => expect(pickFile).toHaveBeenCalledTimes(2));
    expect(await screen.findByRole('button', { name: 'Choose a Money Lover CSV' })).not.toBeDisabled();
  });

  test('a cancelled pick stays on Pick without a message', async () => {
    (pickFile as jest.Mock).mockResolvedValue(null);
    await mount();
    await press('Choose a Money Lover CSV');
    await waitFor(() => expect(pickFile).toHaveBeenCalled());
    expect(screen.queryByTestId('import-preview')).toBeNull();
    expect(screen.getByRole('button', { name: 'Choose a Money Lover CSV' })).toBeTruthy();
  });

  test('a file without Date/Amount shows the format error and stays on Pick', async () => {
    pickBytes(fixture('no-amount.csv'));
    await mount();
    await press('Choose a Money Lover CSV');
    expect(
      await screen.findByText("This doesn't look like a Money Lover export: it has no Date or Amount column."),
    ).toBeTruthy();
    expect(screen.queryByTestId('import-preview')).toBeNull();
    expect(screen.getByRole('button', { name: 'Choose a Money Lover CSV' })).toBeTruthy();
  });

  test('missing USD rate blocks the wallet step', async () => {
    pickBytes(fixture('comma-mdy-usd.csv'));
    const { repo } = await mount();
    await choose();
    await press('Continue');
    await screen.findByTestId('import-wallets');
    expect(await screen.findByText('No exchange rate for USD. Set one in Settings → Rates.')).toBeTruthy();
    expect(screen.getByRole('button', { name: 'Continue' })).toBeDisabled();

    // Setting a rate unblocks it.
    await act(async () => {
      await repo.upsert<RateEntry>('rates', {
        currency: 'USD', rateMilli: 1_310_000, source: 'manual', effectiveAt: '2026-12-09T08:30:00.000Z', cleared: false,
      });
    });
    await waitFor(() => expect(screen.queryByText('No exchange rate for USD. Set one in Settings → Rates.')).toBeNull());
    expect(screen.getByRole('button', { name: 'Continue' })).not.toBeDisabled();
  });
});

describe('sync first', () => {
  test('a synced device imports only after a sync run has finished, showing "Syncing first…"', async () => {
    const run = deferred<{ status: string }>();
    mockSync = { enabled: true, status: 'idle', lastSyncedAt: null, syncNow: jest.fn(() => run.promise) };
    const { services } = await mount();
    const spy = jest.spyOn(services, 'runImport');
    await toCategories();
    await press('Import 6 transactions');
    expect(await screen.findByText('Syncing first…')).toBeTruthy();
    expect(mockSync.syncNow).toHaveBeenCalledTimes(1);
    expect(spy).not.toHaveBeenCalled();
    expect(screen.getByRole('button', { name: 'Back' })).toBeDisabled();
    expect(screen.getByRole('button', { name: 'Import 6 transactions' })).toBeDisabled();

    await act(async () => run.resolve({ status: 'idle' }));
    expect(await screen.findByTestId('import-done')).toBeTruthy();
    expect(spy).toHaveBeenCalledTimes(1);
  });

  test('while syncing first, the mapping cannot change and Android back does nothing', async () => {
    const run = deferred<{ status: string }>();
    mockSync = { enabled: true, status: 'idle', lastSyncedAt: null, syncNow: jest.fn(() => run.promise) };
    const hardwareBack = trackHardwareBack();
    const { services } = await mount();
    const spy = jest.spyOn(services, 'runImport');
    await toCategories();
    await press('Import 6 transactions');
    expect(await screen.findByText('Syncing first…')).toBeTruthy();

    const food = screen.getByRole('button', { name: 'Food & Beverage, Create "Food & Beverage" in Imported' });
    expect(food).toBeDisabled();
    await fireEvent.press(food);
    expect(screen.queryByTestId('category-picker')).toBeNull();
    expect(screen.getByRole('button', { name: 'Salary, Ready to Assign' })).toBeDisabled();
    const keep = screen.getByLabelText('Keep my current balances');
    expect(keep.props.disabled).toBe(true);
    expect(await hardwareBack()).toBe(true);
    expect(screen.getByTestId('import-categories')).toBeTruthy();

    await act(async () => run.resolve({ status: 'idle' }));
    expect(await screen.findByTestId('import-done')).toBeTruthy();
    expect(spy.mock.calls[0][1]).toMatchObject({ keepBalances: true });
  });

  test('after a refused sync the mapping controls work again', async () => {
    mockSync = { enabled: true, status: 'idle', lastSyncedAt: null, syncNow: jest.fn(async () => ({ status: 'offline' })) };
    await mount();
    await toCategories();
    await press('Import 6 transactions');
    expect(await screen.findByText(SYNC_FIRST_OFFLINE)).toBeTruthy();
    expect(screen.getByRole('button', { name: 'Salary, Ready to Assign' })).not.toBeDisabled();
    expect(screen.getByLabelText('Keep my current balances').props.disabled).toBeFalsy();
  });

  test.each(['offline', 'error'])('a sync run that ends %s refuses the import', async (status) => {
    mockSync = { enabled: true, status: 'idle', lastSyncedAt: null, syncNow: jest.fn(async () => ({ status })) };
    const { services, repo } = await mount();
    const before = (await repo.list<Transaction>('transactions')).length;
    const spy = jest.spyOn(services, 'runImport');
    await toCategories();
    await press('Import 6 transactions');
    expect(await screen.findByText(SYNC_FIRST_OFFLINE)).toBeTruthy();
    expect(SYNC_FIRST_OFFLINE).toBe('Connect to the internet to import, so this phone has your latest data first.');
    expect(spy).not.toHaveBeenCalled();
    expect(screen.getByTestId('import-categories')).toBeTruthy();
    expect((await repo.list<Transaction>('transactions')).length).toBe(before);
    expect(screen.getByRole('button', { name: 'Import 6 transactions' })).not.toBeDisabled();
  });

  test('a local-only device (and the web) imports at once, without a sync', async () => {
    await mount();
    await toCategories();
    await press('Import 6 transactions');
    expect(await screen.findByTestId('import-done')).toBeTruthy();
    expect(LOCAL_ONLY.syncNow).not.toHaveBeenCalled();
  });

  test('syncBeforeImport', async () => {
    await expect(syncBeforeImport({ enabled: false, syncNow: jest.fn() })).resolves.toBeUndefined();
    await expect(syncBeforeImport({ enabled: true, syncNow: async () => ({ status: 'idle' }) })).resolves.toBeUndefined();
    await expect(syncBeforeImport({ enabled: true, syncNow: async () => ({ status: 'offline' }) })).rejects.toThrow(SYNC_FIRST_OFFLINE);
    await expect(syncBeforeImport({ enabled: true, syncNow: async () => ({ status: 'error' }) })).rejects.toThrow(SYNC_FIRST_OFFLINE);
    await expect(
      syncBeforeImport({
        enabled: true,
        syncNow: async () => {
          throw new Error('boom');
        },
      }),
    ).rejects.toThrow(SYNC_FIRST_OFFLINE);
  });
});
