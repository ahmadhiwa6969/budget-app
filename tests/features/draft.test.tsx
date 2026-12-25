// An unfinished payment is not lost: the whole app, closed by Android and opened again on the same database.
import React from 'react';
import { AppState, BackHandler } from 'react-native';
import { act, cleanup, fireEvent, renderRouter, screen, waitFor, within } from 'expo-router/testing-library';
import { jpeg, phoneCamera } from '../support/phoneCamera';
import { phoneFiles } from '../support/phoneFiles';
import { fakeSupabase, fakeSyncEngine } from '../support/sessionFakes';
import { BUDGET, seedApp, survivingDb, type World } from '../support/draftApp';

let mockPhone = phoneFiles();
let mockCamera = phoneCamera(() => mockPhone);
let mockPending: any = null;
const mockGetPending = jest.fn(async () => {
  const p = mockPending;
  mockPending = null;
  return p;
});
jest.mock('../../src/platform/nativeFiles', () => ({
  loadFileSystem: async () => mockPhone.fs,
  loadSharing: async () => ({}),
  loadImagePicker: async () => ({ ...mockCamera.picker, getPendingResultAsync: mockGetPending }),
  loadImageManipulator: async () => mockCamera.manipulator,
}));
let mockDriver: any = null;
let mockClient: any = null;
let mockEngine: any = null;
jest.mock('../../src/platform/supabase', () => ({
  get supabase() {
    return mockClient;
  },
  get isSupabaseConfigured() {
    return mockClient !== null;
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
let mockUnlocks = true;
jest.mock('expo-local-authentication', () => ({
  SecurityLevel: { NONE: 0 },
  getEnrolledLevelAsync: jest.fn(async () => 3),
  authenticateAsync: jest.fn(async () => ({ success: mockUnlocks })),
}));
jest.mock('../../src/platform/fx', () => ({ fetchLiveRates: jest.fn(async () => ({})) }));

import { readBudget, replaceBudget } from '../../src/data/restore';
import { exclusive, getSetting, setSetting } from '../../src/data/sqliteRepository';
import { today } from '../../src/data/serviceUtils';
import { keepOnlyPhotoTemps } from '../../src/platform/pickPhoto';
import { parseReceipts } from '../../src/domain/receipts';
import type { BudgetSetting, Category, Payee, ScheduledTransaction, Subtransaction, Transaction } from '../../src/domain/types';

const KEY = 'draft.payment';
const routes = () => ({
  _layout: require('../../app/_layout').default,
  index: require('../../app/index').default,
  add: require('../../app/add').default,
  '(auth)/sign-in': require('../../app/(auth)/sign-in').default,
  'settings/favourites': require('../../app/settings/favourites').default,
  '(tabs)/_layout': require('../../app/(tabs)/_layout').default,
  '(tabs)/plan': require('../../app/(tabs)/plan').default,
  '(tabs)/accounts/_layout': require('../../app/(tabs)/accounts/_layout').default,
  '(tabs)/accounts/index': require('../../app/(tabs)/accounts/index').default,
  '(tabs)/accounts/[id]': require('../../app/(tabs)/accounts/[id]').default,
  '(tabs)/reports': require('../../app/(tabs)/reports').default,
  '(tabs)/more': require('../../app/(tabs)/more').default,
});

jest.setTimeout(30_000);

let disk = survivingDb();
let world: World;
let appState: ((s: string) => void)[] = [];
const toBackground = () => act(async () => appState.forEach((l) => l('background')));
const toFront = () => act(async () => appState.forEach((l) => l('active')));
let backPress: ((event: never) => boolean | null | undefined)[] = [];
/** The phone's Back: the listener that came last is asked first. */
const back = () => act(async () => void [...backPress].reverse().some((l) => l(undefined as never)));
const router = () => require('expo-router').router;
const go = (url: string) => act(async () => router().push(url));
/** The router's test library stops the clock. */
const settle = (ms = 30) => act(async () => void (await jest.advanceTimersByTimeAsync(ms)));

async function start(url = '/plan') {
  await renderRouter(routes(), { initialUrl: url });
  if (url === '/plan') await screen.findByRole('button', { name: 'Add transaction' });
  await settle();
}
/** `also`: before the app opens for the first time. */
async function open(also: (w: World) => Promise<unknown> = async () => {}, settings?: Record<string, string>) {
  const { open: openDb } = disk;
  let isFirst = true;
  mockDriver = {
    destroy: disk.destroy,
    open: async () => {
      const db = await openDb();
      if (isFirst) {
        isFirst = false;
        world = await seedApp(db, settings);
        await also(world);
      } else world = { ...world, db, repo: require('../../src/data/sqliteRepository').createSqliteRepository(db, BUDGET) };
      return db;
    },
  };
  await start();
}
/** Android closes the app: what is on the disk stays as it is at this moment, whatever the app does while it is taken down. */
async function killed(meanwhile: () => unknown = () => {}) {
  disk.freeze();
  const files = new Map(mockPhone.disk);
  await cleanup();
  await jest.advanceTimersByTimeAsync(20);
  await keepOnlyPhotoTemps([]); // the next process remembers nothing
  mockPhone.disk.clear();
  for (const [path, f] of files) mockPhone.disk.set(path, f);
  appState = [];
  backPress = [];
  await meanwhile();
}
async function restart(meanwhile?: () => unknown, url?: string) {
  await killed(meanwhile);
  await start(url);
}
/** Something else writes to the database while the app is closed. */
const whileClosed = (work: (w: World) => Promise<unknown>) => async () => {
  const db = await disk.open();
  const { createSqliteRepository } = require('../../src/data/sqliteRepository');
  const { createServices } = require('../../src/data/services');
  const repo = createSqliteRepository(db, BUDGET);
  await work({ ...world, db, repo, s: createServices(repo, () => 1_500_000) });
  disk.freeze();
};

const button = (name: string | RegExp) => screen.getByRole('button', { name });
const press = async (name: string | RegExp) => fireEvent.press(await screen.findByRole('button', { name }));
const tab = (name: string) => fireEvent.press(screen.getByRole('tab', { name }));
const type = async (...keys: string[]) => {
  for (const k of keys) await fireEvent.press(k === 'back' ? within(screen.getByTestId('keypad')).getByLabelText('Delete digit') : within(screen.getByTestId('keypad')).getByText(k));
};
const note = (text: string) => fireEvent.changeText(screen.getByLabelText('Name / note'), text);
const payee = (text: string) => fireEvent.changeText(screen.getByLabelText('Payee'), text);
const add = async () => {
  await press('Add transaction');
  await screen.findByTestId('quick-add');
};
const card = () => screen.queryByTestId('draft-card');
const isOnCard = (text: string) => waitFor(() => expect(card()).toHaveTextContent(new RegExp(text.replace(/[.$]/g, '\\$&'))));
const resume = async () => {
  await screen.findByTestId('draft-card');
  await press('Continue the unfinished payment');
  await screen.findByTestId('quick-add');
  await settle();
};
const amountIs = (text: string) => expect(screen.getByTestId('amount')).toHaveTextContent(text);
const home = () => waitFor(() => expect(screen.queryByTestId('quick-add')).toBeNull());
const row = () => getSetting(world.db, KEY);
const payments = async () =>
  (await world.repo.list<Transaction>('transactions')).filter((t) => t.kind === 'normal' || t.kind === 'split' || t.kind === 'transfer');
const category = async (name: string) => (await world.repo.list<Category>('categories')).find((c) => c.name === name)!;
const temps = () => mockPhone.names().filter((n) => n.startsWith('/cache/'));
const writes = () => disk.state.statements.filter((s) => /^insert into "settings"/i.test(s) && s.includes(KEY));
const pickCategory = async (name: string) => {
  await press(/^Category/);
  await fireEvent.changeText(await screen.findByLabelText('Search categories'), name);
  await press(name);
};
const ADD_PHOTO = /^Receipt, Add a photo/;
const takePhoto = async () => {
  await press(screen.queryByRole('button', { name: ADD_PHOTO }) ? ADD_PHOTO : 'Add another photo');
  await press('Take a photo');
};
/** The camera is open and gives no answer. */
const cameraStaysOpen = () => mockCamera.picker.launchCameraAsync.mockReturnValue(new Promise(() => {}));

beforeEach(() => {
  mockPhone = phoneFiles();
  mockCamera = phoneCamera(() => mockPhone);
  mockPending = null;
  mockUnlocks = true;
  mockClient = null;
  mockEngine = fakeSyncEngine();
  disk = survivingDb();
  appState = [];
  jest.clearAllMocks();
  jest.spyOn(AppState, 'addEventListener').mockImplementation(((_: string, l: (s: string) => void) => {
    appState.push(l);
    return { remove: () => void (appState = appState.filter((x) => x !== l)) };
  }) as never);
  backPress = [];
  jest.spyOn(BackHandler, 'addEventListener').mockImplementation((_, l) => {
    backPress.push(l);
    return { remove: () => void (backPress = backPress.filter((x) => x !== l)) };
  });
});
afterEach(async () => {
  await cleanup();
  jest.restoreAllMocks();
});

describe('closed by Android, and opened again', () => {
  test('Home offers it; Continue fills the form as it was; it is saved once', async () => {
    await open();
    await add();
    await type('4', '7', '2', '5', '0');
    await payee('Bazaar');
    await note('for Friday');
    await pickCategory('Groceries');
    await toBackground();
    await restart();
    await isOnCard('Unfinished payment · 47,250');
    expect(screen.queryByTestId('quick-add')).toBeNull(); // never by itself
    expect(await payments()).toEqual([]);
    await resume();
    amountIs('47,250');
    expect(screen.getByLabelText('Payee').props.value).toBe('Bazaar');
    expect(screen.getByLabelText('Name / note').props.value).toBe('for Friday');
    expect(button(/^Category, Groceries/)).toBeTruthy();
    await press('Save expense');
    await home();
    expect(card()).toBeNull();
    const paid = await payments();
    expect(paid).toMatchObject([{ amount: -47_250, name: 'for Friday', accountId: world.cash.id, categoryId: (await category('Groceries')).id }]);
    expect(await row()).toBeNull();
    await restart();
    expect(card()).toBeNull();
    expect(await payments()).toHaveLength(1);
  });

  test('without going to the background first: what was typed until shortly before is there', async () => {
    await open();
    await add();
    await type('9', '000');
    await settle(1300);
    await restart();
    await isOnCard('Unfinished payment · 9,000');
  });

  test('after Continue it is kept until it is saved or closed', async () => {
    await open();
    await add();
    await type('9', '000');
    await toBackground();
    await restart();
    await resume();
    await restart();
    await isOnCard('9,000');
    await resume();
    await type('back');
    await toBackground();
    await restart();
    await isOnCard('Unfinished payment · 900');
    await press('Discard the unfinished payment');
    await waitFor(() => expect(card()).toBeNull());
    await restart();
    expect(card()).toBeNull();
    expect(await payments()).toEqual([]);
  });

  test('the day is the one on which it was typed, also when that was Today', async () => {
    await open();
    await add();
    await type('9');
    await toBackground();
    await restart(whileClosed(async (w) => {
      const draft = JSON.parse((await getSetting(w.db, KEY))!);
      expect(draft.date).toBe(today());
      await setSetting(w.db, KEY, JSON.stringify({ ...draft, date: '2026-12-01', time: '10:20' }));
    }));
    await resume();
    await press('Save expense');
    await home();
    expect(await payments()).toMatchObject([{ date: '2026-12-01', time: '10:20' }]);
  });

  test('a split in dollars with its own rate', async () => {
    await open();
    await add();
    await press(/^From/);
    await press(/^Dollars/);
    await type('1', '2', '.', '5', '0');
    await press(/^Rate/);
    await fireEvent.changeText(screen.getByLabelText('Rate'), '1480.5');
    await press('Split');
    const pad = () => within(screen.getByTestId('split-keypad'));
    for (const [part, name, keys] of [[1, 'Groceries', '10'], [2, 'Fuel', '2.50']] as const) {
      await press(new RegExp(`^Part ${part}, `));
      for (const k of keys) await fireEvent.press(pad().getByText(k));
      await press(new RegExp(`^Part ${part} category`));
      await fireEvent.changeText(await screen.findByLabelText('Search categories'), name);
      await press(name);
    }
    await toBackground();
    await restart();
    await isOnCard('Unfinished payment · $12.50');
    await resume();
    amountIs('12.50');
    expect(button(/^Category, Split \(2\)/)).toBeTruthy();
    await press('Save expense');
    await home();
    const [paid, ...more] = await payments();
    expect(more).toEqual([]);
    expect(paid).toMatchObject({ amount: -1250, rateMilli: 1_480_500, kind: 'split', accountId: world.dollars.id });
    expect((await world.repo.list<Subtransaction>('subtransactions')).map((p) => p.amount).sort()).toEqual([-1000, -250].sort());
  });

  test('a transfer with a fee', async () => {
    await open();
    await add();
    await tab('Transfer');
    await type('5', '000');
    await fireEvent.press(within(screen.getByTestId('to-accounts')).getByText('Bank'));
    await press(/^Fee/);
    await type('2', '5', '0');
    await toBackground();
    await restart();
    await isOnCard('5,000');
    await resume();
    amountIs('5,000');
    await press('Save transfer');
    await home();
    expect((await payments()).map((t) => t.amount).sort((a, b) => a - b)).toEqual([-5_000, -250, 5_000]);
    expect(await row()).toBeNull();
  });

  test('a loan', async () => {
    await open(async (w) => {
      const { addPerson } = require('../../src/features/transactions/loan');
      await addPerson(w.repo, w.s, 'lent', 'Ali', 'IQD');
      await addPerson(w.repo, w.s, 'lent', 'Sara', 'IQD');
    });
    await add();
    await tab('Loan');
    await press('Got paid back');
    await press('Sara');
    await type('3', '000');
    await toBackground();
    await restart();
    await resume();
    amountIs('3,000');
    await press('Save loan');
    await home();
    expect(await payments()).toMatchObject([{ amount: 3_000, categoryId: (await category('Lent to Sara')).id }]);
    expect(await row()).toBeNull();
  });
});

describe('when it is written', () => {
  test('not at each key, but once when typing stops; nothing at all for a form that is only looked at', async () => {
    await open();
    await add();
    await toBackground();
    await toFront();
    await settle(1300);
    expect(writes()).toEqual([]);
    await type('1', '2', '3', '4', '5');
    expect(writes()).toEqual([]);
    await settle(1300);
    expect(writes()).toHaveLength(1);
    await toBackground();
    expect(writes()).toHaveLength(1); // it is there already
  });

  test('typed and taken back again: nothing is left to offer', async () => {
    await open();
    await add();
    await type('1');
    await toBackground();
    expect(await row()).not.toBeNull();
    await type('back');
    await toBackground();
    expect(await row()).toBeNull();
  });

  test('the change of a saved payment is not kept', async () => {
    let id = '';
    await open(async (w) => void (id = (await w.s.addTransaction({ accountId: w.cash.id, date: today(), amount: -5_000 })).id));
    await go(`/add?id=${id}`);
    await screen.findByTestId('quick-add');
    await type('9');
    await toBackground();
    expect(await row()).toBeNull();
  });
});

describe('closed on purpose', () => {
  test.each(['X', 'Back'])('%s: nothing is left, also of a write that is under way', async (way) => {
    await open();
    await add();
    await type('9');
    await toBackground();
    expect(await row()).not.toBeNull();
    await type('8');
    let finish = () => {};
    void exclusive(world.db, () => new Promise<void>((r) => (finish = r)));
    await toBackground();
    await (way === 'X' ? press('Close') : back());
    await home();
    expect(card()).toBeNull(); // not for a moment
    await act(async () => finish());
    await settle(1200);
    expect(await row()).toBeNull();
    expect(card()).toBeNull();
  });

  test('taken away by a link to another screen, it is kept', async () => {
    await open();
    await add();
    await type('9');
    await act(async () => router().replace('/accounts'));
    await settle();
    expect(await row()).not.toBeNull();
    await act(async () => router().replace('/plan'));
    await isOnCard('Unfinished payment · 9');
  });
});

describe('never twice', () => {
  const holdDb = () => {
    let finish = () => {};
    void exclusive(world.db, () => new Promise<void>((r) => (finish = r)));
    return () => act(async () => finish());
  };

  test.each(['before', 'after'])('a write that waits %s the save does not bring it back', async (when) => {
    await open();
    await add();
    await type('9');
    const go = holdDb();
    if (when === 'before') await toBackground();
    const saving = press('Save expense'); // ends with the save
    await jest.advanceTimersByTimeAsync(0);
    if (when === 'after') appState.forEach((l) => l('background'));
    await go();
    await saving;
    await home();
    await settle(1200);
    expect(await payments()).toHaveLength(1);
    expect(await row()).toBeNull();
    expect(card()).toBeNull();
  });

  test('the payment and the end of the draft are one change: without one there is not the other', async () => {
    await open();
    await add();
    await type('9');
    await toBackground();
    world.db.$client.exec(`create trigger stop before delete on settings when old.key = '${KEY}' begin select raise(abort, 'stopped'); end`);
    await press('Save expense');
    await screen.findByText(/stopped/);
    expect(await payments()).toEqual([]);
    expect(await row()).not.toBeNull();
    world.db.$client.exec('drop trigger stop');
    await press('Save expense');
    await home();
    expect(await payments()).toHaveLength(1);
    expect(await row()).toBeNull();
  });

  test('a save that fails leaves it, with the last changes, also when the form was closed meanwhile', async () => {
    await open();
    await add();
    await type('9');
    world.db.$client.exec("create trigger full before insert on transactions begin select raise(abort, 'disk full'); end");
    const go = holdDb();
    const saving = fireEvent.press(button('Save expense')); // ends with the save
    await jest.advanceTimersByTimeAsync(0);
    const closing = fireEvent.press(button('Close'));
    await jest.advanceTimersByTimeAsync(0);
    await go();
    await saving;
    await closing;
    await isOnCard('Unfinished payment · 9');
    expect(await payments()).toEqual([]);
  });

  test('a repeating payment: the schedule, its payment and the draft in one change', async () => {
    await open();
    await add();
    await type('7', '000');
    await press(/^Repeat/);
    await press(/^(Every month|Monthly|Month)$/);
    await toBackground();
    await restart();
    await resume();
    await press('Save expense');
    await home();
    expect(await world.repo.list<ScheduledTransaction>('scheduled_transactions')).toHaveLength(1);
    expect(await payments()).toMatchObject([{ amount: -7_000 }]);
    expect(await row()).toBeNull();
    await restart();
    expect(card()).toBeNull();
  });

  test('its favourite fails after it: closed then, only the payment is there', async () => {
    await open();
    await add();
    await type('7', '000');
    await payee('Bazaar');
    await fireEvent(screen.getByRole('switch', { name: 'Save as favourite' }), 'valueChange', true);
    await toBackground();
    await restart();
    await resume();
    expect(screen.getByRole('switch', { name: 'Save as favourite' }).props.value).toBe(true);
    world.db.$client.exec("create trigger nofav before insert on budget_settings begin select raise(abort, 'no'); end");
    jest.spyOn(console, 'warn').mockImplementation(() => {});
    await press('Save expense');
    await screen.findByText(/favourite couldn't be saved/);
    await toBackground();
    await restart();
    expect(card()).toBeNull();
    expect(await payments()).toHaveLength(1);
  });

  test('opened twice, it is saved once', async () => {
    await open();
    await add();
    await type('9');
    await toBackground();
    await restart();
    const url = '/add?draft=1';
    await act(async () => {
      router().push(url);
      router().push(url);
    });
    await settle();
    while (screen.queryByTestId('quick-add')) {
      await press('Save expense');
      await settle();
      if (screen.queryByText(/already saved/)) await press('Close');
      await settle();
    }
    expect(await payments()).toHaveLength(1);
  });
});

describe('Add opened in another way', () => {
  const withDraft = async () => {
    await open();
    await add();
    await type('9', '000');
    await toBackground();
  };

  test('starts empty and leaves the draft until something is typed', async () => {
    await withDraft();
    await restart();
    await go(`/add?accountId=${world.bank.id}`);
    await screen.findByTestId('quick-add');
    amountIs('0');
    await toBackground();
    await press('Close');
    await home();
    await isOnCard('9,000');
    await go('/add');
    await type('5');
    await toBackground();
    await restart();
    await isOnCard('Unfinished payment · 5');
  });

  test('Android opens the app again on the widget’s link: the empty form has a way to the draft', async () => {
    await withDraft();
    await restart(undefined, '/add');
    await screen.findByTestId('quick-add');
    amountIs('0');
    await press('Continue the unfinished payment');
    await settle();
    amountIs('9,000');
    expect(screen.queryByTestId('draft-row')).toBeNull();
    await press('Save expense');
    await home();
    expect(await payments()).toHaveLength(1);
    expect(await row()).toBeNull();
  });
});

describe('two forms open', () => {
  /** 11 in the first; a link opens a second one over it, with 5. */
  const two = async () => {
    await open();
    await add();
    await type('1', '1');
    await go('/add');
    await settle();
    await type('5');
    await settle(1200);
  };
  const kept = async () => JSON.parse((await row()) ?? 'null')?.digits;

  test('the background keeps what is typed in the one in front, however often', async () => {
    await two();
    expect(await kept()).toBe('5');
    for (let i = 0; i < 3; i++) {
      await toBackground();
      await settle();
      expect(await kept()).toBe('5');
      await toFront();
    }
    await type('6');
    await toBackground();
    await restart();
    await isOnCard('Unfinished payment · 56');
  });

  test('what was typed below just before the second one opened is kept until something is typed there', async () => {
    await open();
    await add();
    await type('1', '1');
    await go('/add'); // within the second after the last key
    await settle();
    await toBackground();
    await restart();
    await isOnCard('Unfinished payment · 11');
  });

  test('the second one closed with X: the first one is kept again', async () => {
    await two();
    await press('Close');
    await settle(1200);
    amountIs('11');
    await toBackground();
    await restart();
    await isOnCard('Unfinished payment · 11');
  });

  test('a form that has gone does not write over a newer one, also when its camera answers', async () => {
    let answer = (_: unknown) => {};
    await open();
    await add();
    await type('9');
    mockCamera.picker.launchCameraAsync.mockReturnValue(new Promise((r) => (answer = r)));
    await takePhoto();
    await settle();
    await act(async () => router().replace('/plan'));
    await settle();
    await add();
    await type('5');
    await settle(1200);
    await act(async () => answer({ canceled: false, assets: [{ uri: mockCamera.put('ImagePicker', jpeg(9)) }] }));
    await settle(1200);
    expect(await kept()).toBe('5');
    expect(temps()).toEqual([]);
  });
});

describe('the app lock', () => {
  const lockedOver = async (screenIsUp: () => Promise<unknown>) => {
    await open(undefined, { 'lock.enabled': 'true' });
    await screenIsUp();
    await toBackground();
    await settle(61_000);
    mockUnlocks = false;
    await toFront();
    await screen.findByText('Budget is locked');
  };

  test('Back leaves the app: the form behind it and its draft stay, and it is still locked', async () => {
    const exit = jest.spyOn(BackHandler, 'exitApp').mockImplementation(() => {});
    await lockedOver(async () => {
      await add();
      await type('9');
    });
    await back();
    await settle(1200);
    expect(exit).toHaveBeenCalledTimes(1);
    screen.getByText('Budget is locked');
    expect(await row()).not.toBeNull();
    await toBackground();
    await toFront(); // at once
    await settle();
    screen.getByText('Budget is locked');
    mockUnlocks = true;
    await press('Unlock');
    await waitFor(() => expect(screen.queryByText('Budget is locked')).toBeNull());
    amountIs('9');
    exit.mockClear();
    await back(); // now it is the form's again
    await home();
    expect(exit).not.toHaveBeenCalled();
    expect(await row()).toBeNull();
  });

  test('closed while it is locked, and opened again: the draft is offered', async () => {
    jest.spyOn(BackHandler, 'exitApp').mockImplementation(() => {});
    await lockedOver(async () => {
      await add();
      await type('9');
    });
    await back();
    mockUnlocks = true;
    await restart();
    await isOnCard('Unfinished payment · 9');
  });
});

describe('Continue in the empty form', () => {
  test('what was typed there just before does not take the place of the draft', async () => {
    await open();
    await add();
    await type('9', '000');
    await toBackground();
    await restart();
    await add();
    await payee('Bazaar'); // not written yet
    await press('Continue the unfinished payment');
    await settle();
    amountIs('9,000');
    await toBackground();
    await restart();
    await resume();
    amountIs('9,000');
    expect(screen.getByLabelText('Payee').props.value).toBe('');
  });
});

describe('the phone is full', () => {
  test('the form goes on, and what is said names nothing of the payment', async () => {
    const warn = jest.spyOn(console, 'warn').mockImplementation(() => {});
    await open();
    await add();
    world.db.$client.exec("create trigger full before insert on settings begin select raise(abort, 'full'); end");
    await payee('Secret');
    await type('9');
    await toBackground();
    expect(warn.mock.calls).toEqual([['The unfinished payment could not be kept on this phone.']]);
    world.db.$client.exec('drop trigger full');
    await toBackground();
    expect(JSON.parse((await row())!).digits).toBe('9');
    await press('Save expense');
    await home();
    expect(await payments()).toHaveLength(1);
  });
});

describe('what is no longer there', () => {
  const dollars = async () => {
    await open();
    await add();
    await press(/^From/);
    await press(/^Dollars/);
    await type('1', '2', '.', '5', '0');
    await payee('Bazaar');
    await pickCategory('Groceries');
    await toBackground();
  };

  test('the account: it is left empty, and its amount never becomes one in another currency', async () => {
    await dollars();
    await restart(whileClosed(async (w) => w.s.closeAccount(w.dollars.id)));
    await isOnCard('Unfinished payment · $12.50');
    await resume();
    expect(button('From, Choose')).toBeTruthy();
    amountIs('12.50');
    expect(screen.getByTestId('currency')).toHaveTextContent('USD');
    expect(button('Save expense')).toBeDisabled();
    await press('From, Choose');
    await press(/^Cash/);
    amountIs('0');
    expect(screen.getByTestId('currency')).toHaveTextContent('IQD');
  });

  test('the account, and another one in the same currency is chosen: the amount stays', async () => {
    await dollars();
    await restart(
      whileClosed(async (w) => {
        await w.s.closeAccount(w.dollars.id);
        await w.s.createAccount({ name: 'Safe', type: 'cash', currency: 'USD', startingBalance: 0 });
      }),
    );
    await resume();
    await toBackground();
    await restart(); // still without an account
    await resume();
    await press('From, Choose');
    await press(/^Safe/);
    amountIs('12.50');
  });

  test('the account of a split: its parts are emptied together with the amount', async () => {
    await open();
    await add();
    await press(/^From/);
    await press(/^Dollars/);
    await type('1', '2');
    await press('Split');
    const pad = () => within(screen.getByTestId('split-keypad'));
    for (const [part, keys] of [[1, '10'], [2, '2']] as const) {
      await press(new RegExp(`^Part ${part}, `));
      for (const k of keys) await fireEvent.press(pad().getByText(k));
    }
    await press('Done');
    await toBackground();
    const texts = async () => JSON.parse((await row())!).form.splits.map((p: { text: string }) => p.text);
    expect(await texts()).toEqual(['10', '2']);
    await restart(whileClosed(async (w) => w.s.closeAccount(w.dollars.id)));
    await resume();
    await press('From, Choose');
    await press(/^Cash/);
    amountIs('0');
    await toBackground();
    expect(await texts()).toEqual(['', '']);
  });

  test('the category and the payee', async () => {
    await open(async (w) => w.s.addTransaction({ accountId: w.cash.id, date: '2026-01-01', amount: -1, payeeName: 'Bazaar' }));
    await add();
    await type('9');
    await payee('Bazaar');
    await pickCategory('Groceries');
    await toBackground();
    await restart(
      whileClosed(async (w) => {
        for (const p of await w.repo.list<Payee>('payees')) await w.repo.softDelete('payees', p.id);
        const c = (await w.repo.list<Category>('categories')).find((x) => x.name === 'Groceries')!;
        await w.repo.softDelete('categories', c.id);
      }),
    );
    await resume();
    amountIs('9');
    expect(screen.getByLabelText('Payee').props.value).toBe('');
    expect(button(/^Category, None/)).toBeTruthy();
  });
});

describe('it goes by itself', () => {
  const change = (to: (draft: any) => unknown) =>
    whileClosed(async (w) => setSetting(w.db, KEY, ((t) => (typeof t === 'string' ? t : JSON.stringify(t)))(to(JSON.parse((await getSetting(w.db, KEY))!)))));
  test.each<[string, (d: any) => unknown]>([
    ['after 24 hours', (d) => ({ ...d, savedAt: d.savedAt - 24 * 3_600_000 - 1000 })],
    ['with a time that is far ahead', (d) => ({ ...d, savedAt: d.savedAt + 48 * 3_600_000 })],
    ['of another budget', (d) => ({ ...d, budgetId: 'b2' })],
    ['of another version', (d) => ({ ...d, v: 99 })],
    ['cut off', (d) => JSON.stringify(d).slice(0, 40)],
    ['not an object', () => 'null'],
    ['with a wrong part', (d) => ({ ...d, form: { ...d.form, splits: [{}] } })],
    ['with an amount that is none', (d) => ({ ...d, digits: '1e9' })],
    ['with a file outside its folder', (d) => ({ ...d, photos: [{ id: 'x', file: '../../a', width: 1, height: 1 }] })],
  ])('%s', async (_, to) => {
    await open();
    await add();
    await type('9');
    await toBackground();
    const warn = jest.spyOn(console, 'warn');
    await restart(change(to));
    expect(card()).toBeNull();
    expect(await row()).toBeNull();
    expect(warn).not.toHaveBeenCalled();
    await add();
    amountIs('0');
  });

  test('when a day passes while the app is in the background', async () => {
    await open();
    await add();
    await type('9');
    await toBackground();
    await restart();
    await isOnCard('9');
    const later = Date.now() + 25 * 3_600_000;
    jest.spyOn(Date, 'now').mockReturnValue(later);
    await toFront();
    await waitFor(() => expect(card()).toBeNull());
    expect(await row()).toBeNull();
  });
});

describe('it goes with the data', () => {
  test('a restore takes it, and the open form does not write it again', async () => {
    await open();
    await add();
    await type('9');
    await toBackground();
    const now = await readBudget(world.db, BUDGET);
    await act(async () => replaceBudget(world.db, BUDGET, now, now));
    expect(await row()).toBeNull();
    await type('8');
    await toBackground();
    expect(await row()).toBeNull();
  });

  test('a restore that fails leaves it', async () => {
    await open();
    await add();
    await type('9');
    await toBackground();
    const now = await readBudget(world.db, BUDGET);
    await act(async () => void (await expect(replaceBudget(world.db, BUDGET, { ...now, payees: [{} as never] }, now)).rejects.toThrow()));
    expect(await row()).not.toBeNull();
    await type('8');
    await toBackground();
    expect(JSON.parse((await row())!).digits).toBe('98');
  });

  test('signing out takes it, and the form that closes does not write it again', async () => {
    mockClient = fakeSupabase({ user: { id: 'u1', email: 'me@example.com' } });
    mockEngine.syncNow.mockImplementation(async () => {
      await world.db.$client.exec('delete from outbox');
      return { status: 'idle', pushed: 0, pulled: 0 };
    });
    await open(undefined, { 'auth.userId': 'u1' });
    const old = world.db;
    await add();
    await type('9');
    await takePhoto();
    await screen.findByRole('button', { name: 'Photo' });
    mockCamera.put('ImagePicker', jpeg(9)); // left by an earlier run
    await toBackground();
    expect(await row()).not.toBeNull();
    await type('8');
    // Over the form, which stays open below it.
    await go('/more');
    await press('Sign out');
    await settle();
    const sure = screen.queryByRole('button', { name: /^Sign out (and|anyway)/ });
    if (sure) await fireEvent.press(sure);
    await settle(1500);
    expect(disk.state.opened).toBe(2); // signed out: the phone has a new, empty database
    expect(await getSetting(old, KEY)).toBeNull();
    expect(temps()).toEqual([]);
  });
});

describe('photos', () => {
  /** With a photo, a save waits for timers. */
  const saveWithPhoto = async () => {
    const saving = fireEvent.press(button('Save expense'));
    await jest.advanceTimersByTimeAsync(2000);
    await saving;
    await home();
  };
  const receipts = async () => parseReceipts(await world.repo.list<BudgetSetting>('budget_settings'));
  const withPhoto = async () => {
    await open();
    await add();
    await type('9');
    await takePhoto();
    await screen.findByRole('button', { name: 'Photo' });
    await settle();
  };

  test('come back with the draft, are saved with the payment, and leave no file', async () => {
    await withPhoto();
    await restart();
    expect(temps()).toHaveLength(1);
    await resume();
    await screen.findByRole('button', { name: 'Photo' });
    await saveWithPhoto();
    await waitFor(async () => expect(await receipts()).toHaveLength(1));
    expect((await receipts())[0].transactionId).toBe((await payments())[0].id);
    await waitFor(() => expect(temps()).toEqual([]));
  });

  test.each(['Discard', 'X', 'too old', 'replaced'])('%s: the file goes too', async (way) => {
    await withPhoto();
    if (way === 'too old')
      await restart(
        whileClosed(async (w) => {
          const d = JSON.parse((await getSetting(w.db, KEY))!);
          await setSetting(w.db, KEY, JSON.stringify({ ...d, savedAt: 1 }));
        }),
      );
    else if (way === 'X') {
      await press('Close');
      await home();
    } else {
      await restart();
      expect(temps()).toHaveLength(1);
      if (way === 'Discard') await press('Discard the unfinished payment');
      else {
        await add();
        await type('5');
        await toBackground();
      }
    }
    await waitFor(() => expect(temps()).toEqual([]));
  });

  test('a photo for another payment does not sweep it away', async () => {
    let id = '';
    await open(async (w) => void (id = (await w.s.addTransaction({ accountId: w.cash.id, date: today(), amount: -5_000 })).id));
    await add();
    await type('9');
    await takePhoto();
    await screen.findByRole('button', { name: 'Photo' });
    await settle();
    await restart();
    const [mine] = temps();
    await go(`/add?id=${id}`);
    await screen.findByTestId('quick-add');
    await takePhoto();
    await waitFor(async () => expect(await receipts()).toHaveLength(1));
    await settle();
    expect(temps()).toEqual([mine]);
    expect((await receipts())[0].transactionId).toBe(id);
  });

  test('one whose draft is still waiting to be written is not deleted, whatever else happens', async () => {
    await open();
    await add();
    await type('9');
    await settle(1200);
    let finish = () => {};
    void exclusive(world.db, () => new Promise<void>((r) => (finish = r)));
    await takePhoto();
    await screen.findByRole('button', { name: 'Photo' });
    await settle();
    const leaving = act(async () => router().replace('/plan'));
    await jest.advanceTimersByTimeAsync(100);
    expect(temps()).toHaveLength(1);
    await act(async () => finish());
    await leaving;
    await settle();
    await resume();
    await screen.findByRole('button', { name: 'Photo' });
  });

  test('one that is gone from the phone is said', async () => {
    await withPhoto();
    await restart(() => mockPhone.disk.clear());
    await resume();
    await screen.findByText(/photo of this payment is no longer on this phone/);
    amountIs('9');
  });

  describe('closed while the camera is open', () => {
    const delivered = () => ({ canceled: false, assets: [{ uri: mockCamera.put('ImagePicker', jpeg(5000)), width: 10, height: 10 }] });

    test('the draft is written before; the picture that Android delivers comes with it', async () => {
      await open();
      await add();
      await type('9');
      cameraStaysOpen();
      await takePhoto();
      await settle();
      await restart(() => void (mockPending = delivered()));
      await isOnCard('9');
      expect(temps()).toHaveLength(1);
      await resume();
      await screen.findByRole('button', { name: 'Photo' });
      await saveWithPhoto();
      await waitFor(async () => expect(await receipts()).toHaveLength(1));
      await waitFor(() => expect(temps()).toEqual([]));
    });

    describe('signed in', () => {
      const me = { id: 'u1', email: 'me@example.com' };
      const cameraOpen = async () => {
        mockClient = fakeSupabase({ user: me });
        await open(undefined, { 'auth.userId': 'u1' });
        await add();
        await type('9');
        await takePhoto();
        await screen.findByRole('button', { name: 'Photo' });
        cameraStaysOpen();
        await takePhoto();
        await settle();
      };
      const bothAreThere = async () => {
        await isOnCard('9');
        await settle(1200);
        expect(temps()).toHaveLength(2);
        await resume();
        await screen.findByRole('button', { name: 'Photo 2 of 2' });
      };

      test('the picture comes, and the one from before stays', async () => {
        await cameraOpen();
        await restart(() => void (mockPending = delivered()));
        await bothAreThere();
      });

      test('offline with an expired login: nothing is lost before the owner has signed in again', async () => {
        await cameraOpen();
        await killed(() => void (mockPending = delivered()));
        mockClient = fakeSupabase({ user: null, lookupError: true });
        await renderRouter(routes(), { initialUrl: '/plan' });
        await settle(3000);
        expect(screen.queryByRole('button', { name: 'Add transaction' })).toBeNull();
        expect(await row()).not.toBeNull();
        expect(temps()).toHaveLength(2);
        expect(mockGetPending).not.toHaveBeenCalled();
        const [listener] = mockClient.auth.onAuthStateChange.mock.calls[0];
        await act(async () => listener('SIGNED_IN', { user: me }));
        await settle();
        await bothAreThere();
      });
    });

    test('the empty form has the line before the first key; a picture that comes late still joins the payment', async () => {
      await open();
      await add();
      await type('9');
      cameraStaysOpen();
      await takePhoto();
      await settle();
      const late = delivered();
      await restart(() => void mockGetPending.mockResolvedValueOnce(null).mockResolvedValueOnce(late), '/add');
      await screen.findByTestId('quick-add');
      expect(screen.getByTestId('draft-row')).toHaveTextContent(/Unfinished payment · 9/);
      await press('Continue the unfinished payment');
      amountIs('9');
      await type('5');
      await toBackground();
      expect(JSON.parse((await row())!)).toMatchObject({ digits: '95', isPicking: true }); // closed now, it is asked for again
      await settle(1200);
      await screen.findByRole('button', { name: 'Photo' });
      await saveWithPhoto();
      await waitFor(async () => expect(await receipts()).toHaveLength(1));
      await waitFor(() => expect(temps()).toEqual([]));
      expect(await row()).toBeNull();
    });

    test('nothing typed yet: the picture alone is the draft', async () => {
      await open();
      await add();
      cameraStaysOpen();
      await takePhoto();
      await settle();
      await restart(() => void (mockPending = delivered()));
      await isOnCard('Unfinished payment');
      await resume();
      await screen.findByRole('button', { name: 'Photo' });
    });

    test('nothing typed, and no picture comes: nothing is offered', async () => {
      await open();
      await add();
      cameraStaysOpen();
      await takePhoto();
      await settle();
      await restart();
      await settle(1200);
      expect(card()).toBeNull();
      expect(await row()).toBeNull();
    });

    test('taken for a saved payment: it goes to no draft, and is deleted', async () => {
      let id = '';
      await open(async (w) => void (id = (await w.s.addTransaction({ accountId: w.cash.id, date: today(), amount: -5_000 })).id));
      await add();
      await type('9');
      await toBackground();
      await restart();
      await go(`/add?id=${id}`);
      await screen.findByTestId('quick-add');
      cameraStaysOpen();
      await takePhoto();
      await settle();
      await restart(() => void (mockPending = delivered()));
      await isOnCard('9');
      await waitFor(() => expect(temps()).toEqual([]));
      await resume();
      expect(screen.queryByRole('button', { name: 'Photo' })).toBeNull();
    });
  });
});
