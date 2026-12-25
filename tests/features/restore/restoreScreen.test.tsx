// Restoring a backup, in the real app shell: Back, the tabs and what lies under the screen are part of what is tested.
import React from 'react';
import { BackHandler, Platform } from 'react-native';
import { act, fireEvent, renderRouter, screen, waitFor, within } from 'expo-router/testing-library';
import { BUDGET } from '../../support/fullBudget';
import { memoryFolder } from '../../support/copyFolder';
import { fakeSupabase, fakeSyncEngine, testDeviceDb } from '../../support/sessionFakes';

let mockDriver: any = null;
let mockClient: any = null;
let mockEngine: any = null;
let mockDims = { width: 360, height: 640, scale: 2, fontScale: 1 };
jest.mock('react-native/Libraries/Utilities/useWindowDimensions', () => ({ __esModule: true, default: () => mockDims }));
jest.mock('react-native-safe-area-context', () => {
  const lib = require('react-native-safe-area-context/jest/mock').default;
  return { ...lib, useSafeAreaInsets: () => ({ top: 0, bottom: 0, left: 0, right: 0 }) };
});
jest.mock('../../../src/platform/supabase', () => ({
  get supabase() {
    return mockClient;
  },
  get isSupabaseConfigured() {
    return mockClient !== null;
  },
}));
jest.mock('../../../src/data/deviceDb', () => ({
  get deviceDbDriver() {
    return mockDriver;
  },
}));
jest.mock('../../../src/data/sync/syncEngine', () => ({
  ...jest.requireActual('../../../src/data/sync/syncEngine'),
  createSyncEngine: jest.fn(() => mockEngine),
  supabaseRemote: jest.fn(() => ({})),
}));
jest.mock('../../../src/platform/widgets', () => ({ widgetsAvailable: false, clearAll: jest.fn(async () => {}) }));
jest.mock('../../../src/platform/fx', () => ({ fetchLiveRates: jest.fn(async () => ({})) }));
jest.mock('expo-local-authentication', () => ({
  SecurityLevel: { NONE: 0 },
  getEnrolledLevelAsync: jest.fn(async () => 0),
  authenticateAsync: jest.fn(async () => ({ success: true })),
}));
jest.mock('../../../src/platform/export', () => ({ ...jest.requireActual('../../../src/platform/export'), shareFile: jest.fn(async () => undefined) }));

/** The phone's folder and picker. */
let mockDisk = memoryFolder();
jest.mock('../../../src/platform/restoreCopies', () => ({
  ...jest.requireActual('../../../src/platform/restoreCopies'),
  documentsFolder: async () => mockDisk.folder,
}));
let mockUnsentPhotos: number | null = 0;
jest.mock('../../../src/data/receiptQueue', () => ({ ...jest.requireActual('../../../src/data/receiptQueue'), countUnsentPhotos: async () => mockUnsentPhotos ?? Promise.reject(new Error('EIO /data')) }));
const mockPick = jest.fn();
jest.mock('../../../src/platform/pickBackup', () => ({ pickBackup: (onChosen: () => Promise<void>) => mockPick(onChosen) }));

/** The real thing, watched. `before` runs when the screen calls a step, and can hold it. */
type Hooks = Record<string, (() => unknown) | undefined>;
const mockWatch = { made: [] as any[], before: {} as Hooks, after: {} as Hooks };
jest.mock('../../../src/features/restore/restore', () => {
  const real = jest.requireActual('../../../src/features/restore/restore');
  return {
    ...real,
    prepareRestore: async (...args: any[]) => {
      await mockWatch.before.prepare?.();
      const r = await real.prepareRestore(...args);
      const watched = { ...r };
      for (const step of ['copy', 'replace', 'cancel'])
        watched[step] = jest.fn(async (onAsk?: () => Promise<void>) => {
          await mockWatch.before[step]?.();
          // `ask`: the moment just before the database is asked.
          await r[step](step === 'replace' ? async () => (await onAsk?.(), await mockWatch.before.ask?.()) : undefined);
          await mockWatch.after[step]?.();
        });
      mockWatch.made.push(watched);
      return watched;
    },
  };
});

import type { Repository } from '../../../src/data/repository';
import { createServices, type Services } from '../../../src/data/services';
import { createSqliteRepository } from '../../../src/data/sqliteRepository';
import { parseFavourites } from '../../../src/domain/favourites';
import type { Account, BudgetSetting, Category, ScheduledTransaction, Transaction } from '../../../src/domain/types';
import { exportJson, shareFile } from '../../../src/platform/export';
import { listCopies } from '../../../src/platform/restoreCopies';

const routes = () => ({
  _layout: require('../../../app/_layout').default,
  index: require('../../../app/index').default,
  add: require('../../../app/add').default,
  '(auth)/sign-in': require('../../../app/(auth)/sign-in').default,
  'settings/export': require('../../../app/settings/export').default,
  'favourite/[id]': require('../../../app/favourite/[id]').default,
  'schedule/[id]': require('../../../app/schedule/[id]').default,
  '(tabs)/_layout': require('../../../app/(tabs)/_layout').default,
  '(tabs)/plan': require('../../../app/(tabs)/plan').default,
  '(tabs)/accounts/_layout': require('../../../app/(tabs)/accounts/_layout').default,
  '(tabs)/accounts/index': require('../../../app/(tabs)/accounts/index').default,
  '(tabs)/accounts/[id]': require('../../../app/(tabs)/accounts/[id]').default,
  '(tabs)/reports': require('../../../app/(tabs)/reports').default,
  '(tabs)/more': require('../../../app/(tabs)/more').default,
});

type World = { db: any; repo: Repository; s: Services; cash: Account; backup: string };
type Options = { cloud?: boolean; seed?: (w: World) => Promise<unknown>; after?: (w: World) => Promise<unknown> };
let world: World;
const EXPORTED = new Date(2026, 11, 20, 9, 5);

/** A budget with a payment of 5,000 in a backup, and after that a payment of 7,000 and an account "Bank". */
async function open(url: string, o: Options = {}) {
  mockClient = o.cloud ? fakeSupabase({ user: { id: 'u1', email: 'me@example.com' } }) : null;
  mockDriver = testDeviceDb({ 'budget.id': BUDGET }, async (db: any) => {
    const repo = createSqliteRepository(db, BUDGET);
    const s = createServices(repo, () => 1000);
    await s.seedBudget('Home', ['Groceries', 'Fuel']);
    const cash = await s.createAccount({ name: 'Cash', type: 'cash', currency: 'IQD', startingBalance: 100_000 });
    world = { db, repo, s, cash, backup: '' };
    await s.addTransaction({ accountId: cash.id, date: '2026-12-10', amount: -5_000, payeeName: 'Bakery' });
    await o.seed?.(world);
    world.backup = await exportJson(repo, EXPORTED);
    if (o.after) return void (await o.after(world));
    await s.addTransaction({ accountId: cash.id, date: '2099-01-02', amount: -7_000, payeeName: 'Kiosk' });
    await s.createAccount({ name: 'Bank', type: 'card', currency: 'IQD', startingBalance: 0 });
  });
  await renderRouter(routes(), { initialUrl: '/plan' });
  await screen.findByRole('button', { name: 'Add transaction' });
  await go(url);
}
const router = () => require('expo-router').router;
const go = (url: string) => act(async () => router().push(url));
const button = (name: string | RegExp) => screen.getByRole('button', { name });
const press = async (name: string | RegExp) => fireEvent.press(await screen.findByRole('button', { name }));
const confirmSheet = () => within(screen.getByTestId('restore-confirm'));
const openScreen = (o?: Options) => open('/settings/export', o);
async function compare(o?: Options) {
  await openScreen(o);
  await press('Choose a file');
  await screen.findByTestId('restore-compare');
}
const toQuestion = async () => {
  await press('Use this backup');
  await screen.findByTestId('restore-confirm');
};
async function ask(o?: Options) {
  await compare(o);
  await toQuestion();
}
const pressReplace = () => fireEvent.press(confirmSheet().getByRole('button', { name: 'Replace budget' }));
async function replaceNow() {
  await pressReplace();
  await screen.findByTestId('restore-done');
}
const payees = async () => (await world.repo.list<{ name: string }>('payees')).map((p) => p.name).sort();
const copies = () => listCopies(mockDisk.folder).map((c) => c.name);
/** Everything mounted, also what lies under the screen in front. */
const forms = () => screen.queryAllByTestId('amount', { includeHiddenElements: true });

/** Android's Back: the newest listener that takes it, else the router. */
let listeners: (() => boolean | null | undefined)[] = [];
const androidBack = () =>
  act(async () => {
    for (const l of [...listeners].reverse()) if (l()) return;
    router().back();
  });

beforeEach(() => {
  mockDisk = memoryFolder();
  mockUnsentPhotos = 0;
  mockWatch.made = [];
  mockWatch.before = {};
  mockWatch.after = {};
  mockEngine = fakeSyncEngine();
  mockDims = { ...mockDims, fontScale: 1 };
  mockPick.mockReset().mockImplementation(async (onChosen: () => Promise<void>) => {
    await onChosen();
    return world.backup;
  });
  (shareFile as jest.Mock).mockClear();
  listeners = [];
  jest.spyOn(BackHandler, 'addEventListener').mockImplementation((_, l) => {
    listeners.push(l as () => boolean);
    return { remove: () => void (listeners = listeners.filter((x) => x !== l)) } as never;
  });
});
afterEach(() => jest.restoreAllMocks());

describe('the way to it', () => {
  test('More has Backup and export, with the export cards and the restore card', async () => {
    await open('/more');
    await press(/^Backup and export/);
    expect(await screen.findByRole('header', { name: 'Backup and export' })).toBeTruthy();
    expect(button('Export budget (JSON)')).toBeTruthy();
    expect(screen.getByText('Restore a backup')).toBeTruthy();
    expect(button('Choose a file')).toBeEnabled();
    expect(screen.queryByText('Copies on this phone')).toBeNull();
    await press('Back');
    expect(await screen.findByRole('button', { name: /^Backup and export/ })).toBeTruthy();
  });

  test('while the picker is open a second tap does nothing, and choosing no file changes nothing', async () => {
    let close!: (v: null) => void;
    mockPick.mockReturnValue(new Promise((r) => (close = r)));
    await openScreen();
    await press('Choose a file');
    expect(button('Choose a file')).toBeDisabled();
    expect(button('Export budget (JSON)')).toBeDisabled();
    await act(async () => close(null));
    expect(button('Choose a file')).toBeEnabled();
    expect(button('Export budget (JSON)')).toBeEnabled();
    expect(mockWatch.made).toHaveLength(0);
    mockPick.mockResolvedValue(world.backup);
    await press('Choose a file');
    expect(await screen.findByTestId('restore-compare')).toBeTruthy();
  });

  test('while an export is being shared, no file can be chosen', async () => {
    let shared!: () => void;
    (shareFile as jest.Mock).mockReturnValueOnce(new Promise<void>((r) => (shared = r)));
    await openScreen();
    await press('Export budget (JSON)');
    expect(button('Choose a file')).toBeDisabled();
    await act(async () => shared());
    expect(button('Choose a file')).toBeEnabled();
  });
});

describe('looking and replacing', () => {
  test('shows both sides and what gets lost, asks, replaces, and says what to expect', async () => {
    const seen: Record<string, unknown> = {};
    mockWatch.before.prepare = () => (seen.read = screen.queryByText('Reading the backup…'));
    let synced = 0;
    mockWatch.before.replace = () => void (synced = Date.now());
    mockWatch.before.ask = () => {
      seen.replace = screen.queryByText('Replacing your budget…');
      seen.wait = Date.now() - synced; // time for the phone to draw it
    };
    await compare();
    expect(seen.read).not.toBeNull();
    expect(screen.getByRole('header', { name: 'Restore a backup' })).toBeTruthy();
    for (const row of [
      /^Date: 20 Dec 2026, 09:05 in the file, Today in the app now$/,
      /^Budget: Home in the file, Home in the app now$/,
      /^Accounts: 1 in the file, 2 in the app now, different$/,
      /^Categories: 3 in the file, 3 in the app now$/,
      /^Transactions: 2 in the file, 3 in the app now, different$/,
      /^Latest transaction: \d+ \w+ \d{4} in the file, 2 Jan 2099 in the app now, different$/,
      /^Money on hand: IQD 95,000 in the file, IQD 88,000 in the app now, different$/,
    ])
      expect(screen.getByLabelText(row)).toBeTruthy();
    expect(screen.queryByText('Both sides show the same numbers.')).toBeNull();
    expect(screen.getByText('1 transaction in the app is newer than this backup. It will be removed.')).toBeTruthy();
    // The warning comes before the button.
    expect(screen.getAllByText(/newer than this backup|^Use this backup$/).map((t) => t.props.children)).toEqual([expect.stringContaining('newer'), 'Use this backup']);
    expect(copies()).toHaveLength(0);

    await toQuestion();
    expect(copies()).toHaveLength(1);
    expect(confirmSheet().getByText('Replace your budget?')).toBeTruthy();
    expect(
      confirmSheet().getByText('Everything in the app now is replaced by the backup, on all your devices. A copy of the present budget is kept on this phone.'),
    ).toBeTruthy();
    await replaceNow();
    expect(seen.replace).not.toBeNull();
    expect(seen.wait).toBeGreaterThanOrEqual(100);
    expect(screen.getByText('Your budget was replaced.')).toBeTruthy();
    expect(screen.getByText('The app now has the backup from 20 Dec 2026, 09:05.')).toBeTruthy();
    expect(screen.getByText(/^A copy of the budget you had before is kept on this phone/)).toBeTruthy();
    expect(screen.queryByText(/other devices/)).toBeNull(); // this one doesn't sync
    expect(await payees()).toEqual(['Bakery']);
    expect(copies()).toHaveLength(1);
    // Done leads to the budget. The copy is on the screen the next time.
    await press('Done');
    await waitFor(() => expect(screen).toHavePathname('/plan'));
    await go('/settings/export');
    expect(await screen.findByText('Copies on this phone')).toBeTruthy();
  });

  test('on a phone that syncs, it says when the other devices follow', async () => {
    await ask({ cloud: true });
    await replaceNow();
    expect(screen.getByText('Your other devices follow once this phone and they have synced.')).toBeTruthy();
  });

  test('says so when both sides are equal', async () => {
    await compare({ after: async () => undefined });
    expect(screen.getByText('Both sides show the same numbers.')).toBeTruthy();
    expect(screen.queryByLabelText(/different$/)).toBeNull();
    expect(screen.queryByTestId('restore-warnings')).toBeNull();
    expect(screen.queryByText('Some foreign balances have no exchange rate.')).toBeNull();
    expect(button('Use this backup')).toBeEnabled();
  });

  test('a balance without an exchange rate isn\'t in the money on hand: says so, and calls nothing equal because of it', async () => {
    // The same numbers on both sides, but the app has a euro account that can't be counted.
    await compare({
      seed: async ({ s }) => {
        const old = await s.createAccount({ name: 'Old', type: 'cash', currency: 'IQD', startingBalance: 10_000 });
        await s.addTransaction({ accountId: old.id, date: '2026-12-10', amount: -10_000 });
      },
      after: async ({ s, repo }) => {
        const old = (await repo.list<Account>('accounts')).find((a) => a.name === 'Old')!;
        const abroad = await s.createAccount({ name: 'Abroad', type: 'cash', currency: 'EUR', startingBalance: 0 });
        for (const t of await repo.list<Transaction>('transactions', { accountId: old.id }))
          await repo.upsert<Transaction>('transactions', { ...t, accountId: abroad.id, amount: t.amount > 0 ? 700 : -100 });
        await repo.softDelete('accounts', old.id);
      },
    });
    expect(screen.queryByLabelText(/different$/)).toBeNull();
    expect(screen.getByText('Some foreign balances have no exchange rate.')).toBeTruthy();
    expect(screen.queryByText('Both sides show the same numbers.')).toBeNull();
  });

  test('due payments: how many will be entered, and were', async () => {
    await ask({
      seed: async ({ s, cash }) => {
        for (const payeeName of ['Rent', 'Internet'])
          await s.createSchedule(
            { accountId: cash.id, amount: -1_000, payeeName, rule: { freq: 'month', every: 1 }, startDate: '2026-01-05', maxCount: 1, remind: false },
            '2026-01-01',
          );
      },
    });
    expect(screen.getByText('2 scheduled payments since then will be entered for you to approve.')).toBeTruthy();
    await replaceNow();
    expect(screen.getByText('2 scheduled payments were entered for you to approve.')).toBeTruthy();
  });

  test('with large text each side gets a line of its own', async () => {
    mockDims = { ...mockDims, fontScale: 1.6 };
    await compare();
    const row = within(screen.getByLabelText(/^Accounts: 1 in the file/));
    expect(row.getByText('In the file')).toBeTruthy();
    expect(row.getByText('In the app now')).toBeTruthy();
  });
});

describe('leaving', () => {
  const atStart = async () => expect(await screen.findByRole('button', { name: 'Choose a file' })).toBeEnabled();
  const nothingHappened = async (copiesLeft = 0, isReplaceAsked = false) => {
    await waitFor(() => expect(mockWatch.made[0]?.cancel).toHaveBeenCalled());
    await waitFor(() => expect(copies()).toHaveLength(copiesLeft));
    expect(mockWatch.made).toHaveLength(1);
    expect(mockWatch.made[0].replace).toHaveBeenCalledTimes(isReplaceAsked ? 1 : 0);
    expect(await payees()).toEqual(['Bakery', 'Kiosk']);
  };

  test.each<[string, () => Promise<unknown>]>([
    ['Back', () => press('Back')],
    ["Android's Back", androidBack],
    ['Cancel', () => press('Cancel')],
  ])('%s on the comparison goes one step back', async (_, leave) => {
    await compare();
    await leave();
    await atStart();
    expect(screen).toHavePathname('/settings/export');
    await nothingHappened();
  });

  test.each<[string, () => Promise<unknown>]>([
    ['Cancel', async () => fireEvent.press(confirmSheet().getByRole('button', { name: 'Cancel' }))],
    ['a tap beside it', async () => fireEvent.press(screen.getByLabelText('Close sheet'))],
    ["Android's Back", async () => fireEvent(screen.getByTestId('restore-confirm'), 'requestClose')],
  ])('%s closes the question and deletes the copy', async (_, leave) => {
    await ask();
    expect(copies()).toHaveLength(1);
    await leave();
    await atStart();
    expect(screen.queryByTestId('restore-confirm')).toBeNull();
    await nothingHappened();
  });

  test('a link to another screen that closes this one', async () => {
    await ask();
    await act(async () => router().dismissTo('/plan'));
    await nothingHappened();
  });

  test('a session that ends on its own', async () => {
    await ask({ cloud: true });
    await act(async () => void (await mockClient.auth.signOut()));
    await waitFor(() => expect(screen).toHavePathname('/sign-in'));
    await nothingHappened(1); // not the restore's: the present budget, since it wasn't uploaded
    expect(mockDisk.files.get(copies()[0])).toContain('Kiosk');
  });

  test('Back while the backup is still being read', async () => {
    let read: undefined | (() => void);
    mockWatch.before.prepare = () => new Promise<void>((r) => (read = r));
    await openScreen();
    await press('Choose a file');
    await screen.findByText('Reading the backup…');
    await waitFor(() => expect(read).toBeDefined());
    await androidBack();
    await atStart();
    await act(async () => read!());
    await nothingHappened();
    expect(screen.queryByTestId('restore-compare')).toBeNull();
  });

  test('Back while the copy is being made', async () => {
    let write: undefined | (() => void);
    mockWatch.before.copy = () => new Promise<void>((r) => (write = r));
    await compare();
    await press('Use this backup');
    await screen.findByText('Saving a copy of your present budget…');
    await waitFor(() => expect(write).toBeDefined());
    await press('Back');
    await atStart();
    await act(async () => write!());
    await nothingHappened();
    expect(screen.queryByTestId('restore-confirm')).toBeNull();
  });

  test('with another screen in front, its Back is not taken', async () => {
    await compare();
    await go('/add');
    await screen.findByTestId('amount');
    await androidBack();
    expect(await screen.findByTestId('restore-compare')).toBeTruthy();
    expect(mockWatch.made[0].cancel).not.toHaveBeenCalled();
  });

  test('from the first step Back leaves the screen', async () => {
    await open('/more');
    await go('/settings/export');
    await atStart();
    await androidBack();
    await waitFor(() => expect(screen).toHavePathname('/more'));
  });

  test.each(['Back', "Android's Back"])('%s while it syncs before the replacement: nothing was changed, and a late answer changes nothing', async (way) => {
    let answer: undefined | (() => void);
    await ask({ cloud: true });
    mockWatch.before.replace = () => new Promise<void>((r) => (answer = r));
    await pressReplace();
    await screen.findByText('Syncing your budget first…');
    await waitFor(() => expect(answer).toBeDefined());
    expect(button('Back')).toBeEnabled();
    if (way === 'Back') await press('Back');
    else await androidBack();
    await atStart();
    await act(async () => answer!());
    await nothingHappened(0, true);
    expect(screen.queryByTestId('restore-done')).toBeNull();
  });

  test('not while the budget is being replaced: no button, no Back', async () => {
    let finish: undefined | (() => void);
    mockWatch.before.ask = () => new Promise<void>((r) => (finish = r));
    await ask();
    await pressReplace();
    await screen.findByText('Replacing your budget…');
    await waitFor(() => expect(finish).toBeDefined());
    expect(screen.queryByTestId('restore-confirm')).toBeNull();
    expect(screen.getAllByRole('button').map((b) => b.props.accessibilityLabel)).toEqual(['Back']);
    expect(button('Back')).toBeDisabled();
    await androidBack();
    expect(screen.getByText('Replacing your budget…')).toBeTruthy();
    expect(screen).toHavePathname('/settings/export');
    expect(mockWatch.made[0].cancel).not.toHaveBeenCalled();
    await act(async () => finish!());
    await screen.findByTestId('restore-done');
  });
});

describe('when it fails', () => {
  test('a damaged file: says so, and another can be chosen', async () => {
    await openScreen();
    const good = world.backup;
    world.backup = good.replace('Bakery', 'Bakerz');
    await press('Choose a file');
    expect(await screen.findByText('This backup is damaged, so nothing was changed.')).toBeTruthy();
    expect(screen.queryByRole('button', { name: 'Try again' })).toBeNull();
    world.backup = good;
    await press('Choose another file');
    expect(await screen.findByTestId('restore-compare')).toBeTruthy();
  });

  test('a file that cannot be opened: no words of the phone', async () => {
    mockPick.mockRejectedValue(new Error('ENOENT content://x'));
    await openScreen();
    await press('Choose a file');
    expect(await screen.findByText("This file couldn't be opened. Save it on this phone first, then choose it again.")).toBeTruthy();
    expect(screen.queryByText(/ENOENT/)).toBeNull();
    await press('Cancel');
    expect(await screen.findByRole('button', { name: 'Choose a file' })).toBeEnabled();
  });

  test('offline: Try again reads the same file, without choosing it again', async () => {
    await openScreen({ cloud: true });
    mockEngine.syncNow.mockResolvedValueOnce({ status: 'offline' });
    await press('Choose a file');
    expect(await screen.findByText('Connect to the internet to restore, so this phone has your latest data first.')).toBeTruthy();
    await press('Try again');
    expect(await screen.findByTestId('restore-compare')).toBeTruthy();
    expect(mockPick).toHaveBeenCalledTimes(1);
  });

  test('an error that nobody foresaw shows no words of the database', async () => {
    mockWatch.before.prepare = () => {
      throw new Error('SQLITE_ERROR: Bakery');
    };
    await openScreen();
    await press('Choose a file');
    expect(await screen.findByText('Something went wrong, so nothing was changed. Try again.')).toBeTruthy();
    expect(screen.queryByText(/SQLITE/)).toBeNull();
  });

  test('no room for the copy: stays on the comparison and can be tried again', async () => {
    await compare();
    mockDisk.failAt(2);
    await press('Use this backup');
    expect(await screen.findByText("Your present budget couldn't be saved first, so nothing was changed.")).toBeTruthy();
    expect(screen.queryByTestId('restore-confirm')).toBeNull();
    mockDisk.failAt(Infinity);
    await toQuestion();
    expect(screen.queryByText(/couldn't be saved/)).toBeNull();
  });

  test('a sync that never answers: after half a minute back on the comparison, and it can be tried again', async () => {
    await ask({ cloud: true });
    mockEngine.syncNow.mockReturnValueOnce(new Promise(() => {}));
    await pressReplace();
    await screen.findByText('Syncing your budget first…');
    await act(async () => void (await jest.advanceTimersByTimeAsync(31_000)));
    expect(await screen.findByText(/^Your budget couldn't be synced first/)).toBeTruthy();
    expect(screen.getByTestId('restore-compare')).toBeTruthy();
    expect(await payees()).toEqual(['Bakery', 'Kiosk']);
    await toQuestion();
    await replaceNow();
    expect(await payees()).toEqual(['Bakery']);
  });

  test('offline at the last moment: back on the comparison, and the next try goes through', async () => {
    await ask({ cloud: true });
    mockEngine.syncNow.mockResolvedValueOnce({ status: 'offline' });
    await pressReplace();
    expect(await screen.findByText(/^Connect to the internet to restore/)).toBeTruthy();
    expect(screen.getByTestId('restore-compare')).toBeTruthy();
    expect(await payees()).toEqual(['Bakery', 'Kiosk']);
    await toQuestion();
    await replaceNow();
    expect(await payees()).toEqual(['Bakery']);
    expect(copies()).toHaveLength(1);
  });

  test.each(['Use this backup', 'Replace budget'])('the budget changed before "%s": shows the new numbers and says so', async (at) => {
    await (at === 'Replace budget' ? ask() : compare());
    await act(async () => void (await world.s.addTransaction({ accountId: world.cash.id, date: '2026-12-11', amount: -1 })));
    await press(at);
    expect(await screen.findByText('Your budget changed meanwhile. Look at it again.')).toBeTruthy();
    expect(await screen.findByLabelText(/^Transactions: 2 in the file, 4 in the app now, different$/)).toBeTruthy();
    expect(mockWatch.made).toHaveLength(2);
    expect(mockWatch.made[0].cancel).toHaveBeenCalled();
    expect(mockPick).toHaveBeenCalledTimes(1);
    await waitFor(() => expect(copies()).toHaveLength(0));
    await toQuestion();
    await replaceNow();
    expect(await payees()).toEqual(['Bakery']);
  });
});

describe('what was open before', () => {
  test('an Add form, a schedule and a favourite left open underneath are gone', async () => {
    let schedule!: ScheduledTransaction;
    let favourite = '';
    await open('/add', {
      after: async ({ s, repo }) => {
        const bank = await s.createAccount({ name: 'Bank', type: 'card', currency: 'IQD', startingBalance: 0 });
        const fuel = (await repo.list<Category>('categories')).find((c) => c.name === 'Fuel')!;
        schedule = await s.createSchedule(
          { accountId: bank.id, categoryId: fuel.id, payeeName: 'Generator', amount: -9_000, rule: { freq: 'month', every: 1 }, startDate: '2099-01-01', remind: false },
          '2026-12-23',
        );
        await s.saveFavourite({ name: 'Taxi', mode: 'expense', amount: 3_000, accountId: bank.id, payeeId: null, categoryId: fuel.id, memo: null });
        favourite = parseFavourites(await repo.list<BudgetSetting>('budget_settings'))[0].id;
      },
    });
    await screen.findByTestId('amount');
    await go(`/schedule/${schedule.id}`);
    await go(`/favourite/${favourite}`);
    await screen.findByDisplayValue('Taxi');
    await waitFor(() => expect(forms()).toHaveLength(3));
    await go('/settings/export');
    await press('Choose a file');
    await toQuestion();
    expect(forms()).toHaveLength(3);
    await replaceNow();
    await waitFor(() => expect(forms()).toHaveLength(0));
    await press('Done');
    await waitFor(() => expect(screen).toHavePathname('/plan'));
    expect(router().canDismiss()).toBe(false);
  });

  test('a form opened on top while it was running is gone too', async () => {
    let finish: undefined | (() => void);
    mockWatch.before.ask = () => new Promise<void>((r) => (finish = r));
    await ask();
    await pressReplace();
    await waitFor(() => expect(finish).toBeDefined());
    await go('/add');
    await screen.findByTestId('amount');
    await act(async () => finish!());
    await screen.findByTestId('restore-done');
    expect(screen).toHavePathname('/settings/export');
    expect(forms()).toHaveLength(0);
  });

  test('also when a link closed this screen while it was running', async () => {
    let finish: undefined | (() => void);
    mockWatch.after.replace = () => new Promise<void>((r) => (finish = r));
    await ask();
    await pressReplace();
    await waitFor(() => expect(finish).toBeDefined());
    await act(async () => router().dismissTo('/plan'));
    await go('/add');
    await screen.findByTestId('amount');
    await act(async () => finish!());
    expect(await payees()).toEqual(['Bakery']);
    await waitFor(() => expect(forms()).toHaveLength(0));
    expect(screen).toHavePathname('/plan');
  });

  test('a session that ended while it was running stays on Sign in', async () => {
    let finish: undefined | (() => void);
    mockWatch.after.replace = () => new Promise<void>((r) => (finish = r));
    await ask({ cloud: true });
    await pressReplace();
    await waitFor(() => expect(finish).toBeDefined());
    await act(async () => void (await mockClient.auth.signOut()));
    await waitFor(() => expect(screen).toHavePathname('/sign-in'));
    await act(async () => finish!());
    await act(async () => void jest.advanceTimersByTime(300));
    expect(screen).toHavePathname('/sign-in');
  });

  test("the tabs start afresh: not on an account that isn't there any more, and with the new numbers", async () => {
    await open('/accounts');
    await press(/^Bank, /);
    await screen.findByRole('header', { name: 'Bank' });
    await go('/more');
    await go('/settings/export');
    await press('Choose a file');
    await toQuestion();
    await replaceNow();
    await press('Done');
    await waitFor(() => expect(screen).toHavePathname('/plan'));
    await fireEvent.press(screen.getByLabelText(/^Accounts, tab/));
    await waitFor(() => expect(screen).toHavePathname('/accounts'));
    expect(await screen.findByRole('button', { name: /^Cash, / })).toBeTruthy();
    expect(within(screen.getByTestId('accounts-total')).getByText('IQD 95,000')).toBeTruthy();
    expect(screen.queryAllByText('Bank', { includeHiddenElements: true })).toHaveLength(0);
    await fireEvent.press(screen.getByLabelText(/^Plan, tab/));
    await press('Add transaction');
    expect(await screen.findByTestId('amount')).toBeTruthy();
    expect(await world.repo.list<Transaction>('transactions')).toHaveLength(2);
  });
});

describe('the copies', () => {
  const NAME = 'before-restore-2026-12-19-08-30-00.json';
  const LINE = 'The copy of your budget on this phone will be deleted.';
  const withCopy = (o: Options = {}): Options => ({
    ...o,
    seed: async (w: World) => {
      await o.seed?.(w);
      mockDisk = memoryFolder({ [NAME]: await exportJson(w.repo, new Date(2026, 11, 19, 8, 30)) });
    },
  });
  const allSent = async ({ db }: World) => void (await db.delete(require('../../../src/data/schema').outbox));
  const signOutSheet = () => within(screen.getByTestId('sign-out-sheet'));

  test('Restore goes the same way as a file, and keeps the old copy when given up', async () => {
    await openScreen(withCopy());
    expect(await screen.findByText('Copies on this phone')).toBeTruthy();
    expect(screen.getByText('19 Dec 2026, 08:30')).toBeTruthy();
    await press('Restore the copy from 19 Dec 2026, 08:30');
    expect(await screen.findByLabelText(/^Date: 19 Dec 2026, 08:30 in the file/)).toBeTruthy();
    expect(mockPick).not.toHaveBeenCalled();
    await toQuestion();
    await fireEvent.press(confirmSheet().getByRole('button', { name: 'Cancel' }));
    await waitFor(() => expect(copies()).toEqual([NAME]));
    await press('Restore the copy from 19 Dec 2026, 08:30');
    await toQuestion();
    await replaceNow();
    expect(await payees()).toEqual(['Bakery']);
    expect(copies()).toHaveLength(2);
  });

  test('Share gives the file to the phone as the export does', async () => {
    await openScreen(withCopy());
    await press('Share the copy from 19 Dec 2026, 08:30');
    await waitFor(() => expect(shareFile).toHaveBeenCalledWith(NAME, mockDisk.files.get(NAME), 'application/json'));
  });

  test('one that cannot be read or shared says so', async () => {
    await openScreen(withCopy());
    (shareFile as jest.Mock).mockRejectedValueOnce(new Error('ENOENT /data/user'));
    await press('Share the copy from 19 Dec 2026, 08:30');
    expect(await screen.findByText("This copy couldn't be shared.")).toBeTruthy();
    mockDisk.folder.read = async () => Promise.reject(new Error('ENOENT /data/user'));
    await press('Restore the copy from 19 Dec 2026, 08:30');
    expect(await screen.findByText("This copy couldn't be opened.")).toBeTruthy();
    expect(screen.queryByText(/ENOENT/)).toBeNull();
    expect(screen.queryByRole('button', { name: 'Choose another file' })).toBeNull();
  });

  test('signing out names them, and deletes them', async () => {
    await open('/more', withCopy({ cloud: true, after: allSent }));
    await press('Sign out');
    await screen.findByTestId('sign-out-sheet');
    expect(signOutSheet().getByText('Sign out?')).toBeTruthy();
    expect(signOutSheet().getByText(LINE)).toBeTruthy();
    expect(mockClient.auth.signOut).not.toHaveBeenCalled();
    await fireEvent.press(signOutSheet().getByRole('button', { name: 'Cancel' }));
    expect(copies()).toEqual([NAME]);
    await press('Sign out');
    await screen.findByTestId('sign-out-sheet');
    await fireEvent.press(signOutSheet().getByRole('button', { name: 'Sign out' }));
    await waitFor(() => expect(screen).toHavePathname('/sign-in'));
    expect(copies()).toEqual([]);
  });

  test('without copies and with everything sent, signing out asks nothing', async () => {
    await open('/more', { cloud: true, after: allSent });
    await press('Sign out');
    await waitFor(() => expect(screen).toHavePathname('/sign-in'));
  });

  test('signing out with changes that have not synced names both', async () => {
    await open('/more', withCopy({ cloud: true }));
    await press('Sign out');
    await screen.findByText('Sign out?');
    await fireEvent.press(signOutSheet().getByRole('button', { name: 'Sign out' }));
    expect(await screen.findByText("You have changes that haven't synced. Sign out and lose them?")).toBeTruthy();
    expect(screen.getByText(LINE)).toBeTruthy();
    expect(screen.queryByText(/^Your restored budget/)).toBeNull();
    expect(copies()).toEqual([NAME]);
    await press('Sign out and lose changes');
    await waitFor(() => expect(copies()).toEqual([]));
  });

  test.each<[number | null, string]>([
    [1, "1 photo of a receipt isn't uploaded yet. It will be lost."],
    [2, "2 photos of receipts aren't uploaded yet. They will be lost."],
    [null, "Budget couldn't check whether all photos of receipts are uploaded. Some may be lost."],
  ])('signing out with %s photos that are not uploaded says so', async (n, line) => {
    mockUnsentPhotos = n;
    await open('/more', { cloud: true, after: allSent });
    await press('Sign out');
    await screen.findByTestId('sign-out-sheet');
    expect(signOutSheet().getByText('Sign out?')).toBeTruthy(); // all changes were sent
    expect(signOutSheet().getByText(line)).toBeTruthy();
    expect(mockClient.auth.signOut).not.toHaveBeenCalled();
    await press('Sign out anyway');
    await waitFor(() => expect(screen).toHavePathname('/sign-in'));
  });

  test('with unsent changes as well, it says both', async () => {
    mockUnsentPhotos = 2;
    await open('/more', { cloud: true });
    await press('Sign out');
    await screen.findByTestId('sign-out-sheet');
    expect(signOutSheet().getByText("You have changes that haven't synced. Sign out and lose them?")).toBeTruthy();
    expect(signOutSheet().getByText("2 photos of receipts aren't uploaded yet. They will be lost.")).toBeTruthy();
    expect(signOutSheet().getByRole('button', { name: 'Sign out and lose changes' })).toBeTruthy();
  });

  test('signing out while a restored budget is not uploaded completely says so', async () => {
    await ask({ cloud: true });
    await replaceNow();
    await press('Done');
    await go('/more');
    await press('Sign out');
    await screen.findByTestId('sign-out-sheet');
    const line = "Your restored budget isn't uploaded completely. If you sign out now, your account keeps a mix of the old and the restored budget.";
    expect(signOutSheet().getByText(line)).toBeTruthy();
    await fireEvent.press(signOutSheet().getByRole('button', { name: 'Sign out' }));
    await screen.findByRole('button', { name: 'Sign out and lose changes' });
    expect(signOutSheet().getByText(line)).toBeTruthy();
  });
});

test('on the web the card says where it works', async () => {
  const { render } = require('@testing-library/react-native');
  const { RestoreCards } = require('../../../src/features/restore/RestoreCards');
  const os = jest.replaceProperty(Platform, 'OS', 'web');
  await render(<RestoreCards restore={{ canRestore: false, copies: [] }} disabled={false} />);
  expect(screen.getByText('Restore a backup')).toBeTruthy();
  expect(screen.getByText('Restore works in the Android app.')).toBeTruthy();
  expect(screen.queryByRole('button')).toBeNull();
  os.restore();
});
