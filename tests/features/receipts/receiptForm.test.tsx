// Photos on the form of a payment: real storage, with stand-ins for the camera, the resizer and the phone's files.
import React from 'react';
import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react-native';
import { Linking } from 'react-native';
import { SheetsHidden } from '../../../src/ui/components';
import { jpeg, phoneCamera } from '../../support/phoneCamera';
import { phoneFiles } from '../../support/phoneFiles';
import { testDeviceDb } from '../../support/sessionFakes';

let mockPhone = phoneFiles();
let mockCamera = phoneCamera(() => mockPhone);
jest.mock('../../../src/platform/nativeFiles', () => ({
  loadFileSystem: async () => mockPhone.fs,
  loadSharing: async () => ({}),
  loadImagePicker: async () => mockCamera.picker,
  loadImageManipulator: async () => mockCamera.manipulator,
}));
jest.mock('../../../src/platform/fx', () => ({ fetchLiveRates: jest.fn(async () => ({})) }));
let mockParams: Record<string, string | undefined> = {};
const mockBack = jest.fn();
jest.mock('expo-router', () => ({
  ...jest.requireActual('expo-router'),
  useRouter: () => ({ back: mockBack, replace: jest.fn(), push: jest.fn(), canGoBack: () => true }),
  useLocalSearchParams: () => mockParams,
}));

import AddRoute from '../../../app/add';
import type { ReceiptStore } from '../../../src/data/receiptStore';
import type { Repository } from '../../../src/data/repository';
import type { Services } from '../../../src/data/services';
import { today } from '../../../src/data/serviceUtils';
import { parseReceipts } from '../../../src/domain/receipts';
import type { Account, BudgetSetting, ScheduledTransaction, Transaction } from '../../../src/domain/types';
import { DataProvider, useDataReady, useReceiptStore, useRepo, useServices } from '../../../src/features/data';
import { PICTURE_WORDS } from '../../../src/features/receipts/words';
import { SessionProvider } from '../../../src/features/session';
import { PHOTO_NOT_SAVED } from '../../../src/platform/receiptFiles';

type World = { s: Services; repo: Repository; store: ReceiptStore; cash: Account; usd: Account };
type Out = { services?: Services; repo?: Repository; store?: ReceiptStore };
function Probe({ out, children }: { out: Out; children: () => React.ReactNode }) {
  return useDataReady() ? <Inner out={out}>{children}</Inner> : null;
}
function Inner({ out, children }: { out: Out; children: () => React.ReactNode }) {
  out.services = useServices();
  out.repo = useRepo();
  out.store = useReceiptStore();
  return <>{children()}</>;
}
let setCovered: (isCovered: boolean) => Promise<void>;
let close: () => Promise<void>;

async function mount(seed: (w: World) => Promise<Record<string, string> | void> = async () => {}): Promise<World> {
  const out: Out = {};
  let isOpen = false;
  let isCovered = false;
  const tree = () => (
    <SheetsHidden hidden={isCovered}>
      <SessionProvider client={null} deviceDb={testDeviceDb({ 'budget.id': 'b1' })}>
        <DataProvider>
          <Probe out={out}>{() => (isOpen ? <AddRoute /> : null)}</Probe>
        </DataProvider>
      </SessionProvider>
    </SheetsHidden>
  );
  const r = await render(tree());
  setCovered = async (to) => {
    isCovered = to;
    await r.rerender(tree());
  };
  close = async () => {
    isOpen = false;
    await r.rerender(tree());
  };
  await waitFor(() => expect(out.services).toBeDefined());
  const { services: s, repo, store } = out as Required<Out>;
  let world!: World;
  await act(async () => {
    await s.seedBudget('Home', ['Groceries']);
    await s.setManualRate('USD', 1_500_000);
    const account = (name: string, currency: 'IQD' | 'USD') => s.createAccount({ name, type: 'cash', currency, startingBalance: 0 });
    world = { s, repo, store, cash: await account('Cash', 'IQD'), usd: await account('Dollars', 'USD') };
    mockParams = (await seed(world)) ?? {};
    await repo.list('rates');
  });
  isOpen = true;
  await r.rerender(tree());
  await screen.findByTestId('quick-add');
  return world;
}

const button = (name: string | RegExp) => screen.getByRole('button', { name });
const press = (name: string | RegExp) => fireEvent.press(button(name));
const type = async (...keys: string[]) => {
  for (const k of keys) await fireEvent.press(within(screen.getByTestId('keypad')).getByText(k));
};
const touch = { stopPropagation() {}, persist() {}, nativeEvent: {} };
/** A tap that doesn't wait for what it starts. */
const tap = (name: string) => act(async () => void button(name).props.onClick(touch));
const flush = (ms = 30) => act(async () => void (await new Promise((r) => setTimeout(r, ms))));
const ADD = /^Receipt, Add a photo/;
const choose = async (from = 'Choose a photo') => {
  await press(screen.queryByRole('button', { name: ADD }) ? ADD : 'Add another photo');
  await press(from);
};
const closed = () => waitFor(() => expect(mockBack).toHaveBeenCalledTimes(1));
const payments = async (w: World) => (await w.repo.list<Transaction>('transactions')).filter((t) => t.kind === 'normal' || t.kind === 'split');
const receipts = async (w: World) => parseReceipts(await w.repo.list<BudgetSetting>('budget_settings'));
const pictures = () => mockPhone.names().filter((n) => n.startsWith('/documents/receipts/'));
const temps = () => mockPhone.names().filter((n) => n.startsWith('/cache/'));
const withPayment = async (w: World) => ({ id: (await w.s.addTransaction({ accountId: w.cash.id, date: today(), amount: -5_000 })).id });
const withPhoto = async (w: World) => {
  const { id } = await withPayment(w);
  await w.store.add({ transactionId: id, bytes: jpeg(9), width: 3, height: 4 });
  return { id };
};
/** Adding fails until it is called. */
const breakAdd = (): (() => void) => {
  mockPhone.state.space = 10;
  return () => void (mockPhone.state.space = Infinity);
};
const gate = () => {
  let open = () => {};
  const wait = new Promise<void>((r) => (open = r));
  return { open: () => act(async () => open()), wait };
};
const NOT_IN = "Saved, but the photo couldn't be added. Try again.";
const PAID = 'The payment is saved. Only the photo is left to add.';

beforeEach(() => {
  mockPhone = phoneFiles();
  mockCamera = phoneCamera(() => mockPhone);
  jest.clearAllMocks();
});
afterEach(() => jest.restoreAllMocks());

describe('a new payment', () => {
  test('without a photo: one row, and nothing about photos is loaded, read or asked', async () => {
    const w = await mount();
    const uploads = jest.spyOn(w.store, 'uploads');
    expect(screen.getAllByText('Receipt')).toHaveLength(1);
    await type('5');
    await press('Save expense');
    await closed();
    expect(uploads).not.toHaveBeenCalled();
    expect(mockCamera.picker.requestCameraPermissionsAsync).not.toHaveBeenCalled();
    expect(await receipts(w)).toEqual([]);
  });

  test('the photo is stored with it, after it, and no other file stays', async () => {
    const w = await mount();
    await type('5');
    await choose('Take a photo');
    await screen.findByRole('button', { name: 'Photo' });
    expect(screen.queryByRole('button', { name: 'Choose a photo' })).toBeNull(); // the sheet is closed
    expect(await payments(w)).toEqual([]);
    expect(pictures()).toEqual([]);
    await press('Save expense');
    await closed();
    const [paid, ...more] = await payments(w);
    expect(more).toEqual([]);
    expect(await receipts(w)).toMatchObject([{ transactionId: paid.id, width: 1600, height: 1200 }]);
    expect(pictures()).toHaveLength(1);
    expect(Buffer.from(mockPhone.disk.get(pictures()[0])!.bytes).includes('Exif')).toBe(false);
    expect(temps()).toEqual([]);
  });

  test('three at most, in their order; one can be removed and brought back', async () => {
    const w = await mount();
    await type('5');
    for (const n of [1, 2, 3]) {
      mockCamera.state.photo = { width: n * 100, height: 100 };
      await choose();
      await waitFor(() => expect(screen.getAllByRole('button', { name: /^Photo/ })).toHaveLength(n));
    }
    expect(screen.queryByRole('button', { name: 'Add another photo' })).toBeNull();
    await press('Photo 2 of 3');
    await press('Remove photo');
    expect(screen.getAllByRole('button', { name: /^Photo/ })).toHaveLength(2);
    await press('Undo removing the photo');
    expect(screen.getAllByRole('button', { name: /^Photo/ })).toHaveLength(3);
    await press('Photo 1 of 3');
    await press('Remove photo');
    await press('Save expense');
    await closed();
    expect((await receipts(w)).map((r) => r.width)).toEqual([300, 200]);
    await close();
    expect(temps()).toEqual([]);
  });

  test('closed without saving: nothing stays', async () => {
    const w = await mount();
    await choose();
    await screen.findByRole('button', { name: 'Photo' });
    await press('Close'); // gone in another way, it stays for the unfinished payment (draft.test.tsx)
    await close();
    await flush();
    expect(mockPhone.names()).toEqual([]);
    expect(await receipts(w)).toEqual([]);
  });

  test('a photo that fails is said; Try again adds it, and never a second payment', async () => {
    const w = await mount();
    await type('5');
    await choose();
    await screen.findByRole('button', { name: 'Photo' });
    const repair = breakAdd();
    await press('Save expense');
    await screen.findByText(NOT_IN);
    screen.getByText(PAID);
    screen.getByText(PHOTO_NOT_SAVED);
    expect(mockBack).not.toHaveBeenCalled();
    await press('Try again');
    await screen.findByText(NOT_IN);
    expect(await payments(w)).toHaveLength(1);
    repair();
    await press('Try again');
    await closed();
    const [paid, ...more] = await payments(w);
    expect(more).toEqual([]);
    expect(await receipts(w)).toMatchObject([{ transactionId: paid.id }]);
  });

  test('it can be given up: without the photo, the button only closes', async () => {
    const w = await mount();
    await type('5');
    await choose();
    await screen.findByRole('button', { name: 'Photo' });
    breakAdd();
    await press('Save expense');
    await screen.findByText(NOT_IN);
    await press('Photo, not added');
    await press('Remove photo');
    await press('Done');
    await closed();
    expect(await payments(w)).toHaveLength(1);
    expect(await receipts(w)).toEqual([]);
  });

  test('the favourite and the photo fail in the same save: both are said, and each is saved once', async () => {
    const w = await mount();
    await type('5');
    await choose();
    await screen.findByRole('button', { name: 'Photo' });
    await fireEvent(screen.getByLabelText('Save as favourite'), 'valueChange', true);
    await fireEvent.changeText(screen.getByLabelText('Name'), 'Lunch');
    const favourite = jest.spyOn(w.s, 'saveFavourite').mockRejectedValueOnce(new Error('x'));
    jest.spyOn(console, 'warn').mockImplementation(() => {});
    const repair = breakAdd();
    await press('Save expense');
    await screen.findByText("Saved, but the photo and the favourite couldn't be. Try again.");
    screen.getByText('The payment is saved. Only the photo and the favourite are left to save.');
    await press('Try again'); // the favourite goes in, the photo not yet
    await screen.findByText(NOT_IN);
    expect(screen.queryByLabelText('Save as favourite')).toBeNull();
    repair();
    await press('Try again');
    await closed();
    expect(favourite).toHaveBeenCalledTimes(2);
    expect(await payments(w)).toHaveLength(1);
    expect(await receipts(w)).toHaveLength(1);
  });

  test('saved while the photo is still made small: the payment first, then the photo', async () => {
    const w = await mount();
    await type('5');
    const { open, wait } = gate();
    const real = mockCamera.manipulator.ImageManipulator.manipulate;
    mockCamera.manipulator.ImageManipulator.manipulate = (uri, o) => {
      const c = real(uri, o);
      return { ...c, renderAsync: () => wait.then(c.renderAsync) };
    };
    await choose();
    await screen.findByText('Adding the photo…');
    await tap('Save expense');
    await waitFor(async () => expect(await payments(w)).toHaveLength(1));
    expect(mockBack).not.toHaveBeenCalled();
    await flush(800);
    screen.getByText('The payment is saved. Its photo is still being added. Keep this open until then.');
    await open();
    await closed();
    expect(await receipts(w)).toHaveLength(1);
  });

  test('saved while the photo turns out to be unreadable: that is said, the screen stays', async () => {
    const w = await mount();
    await type('5');
    const { open, wait } = gate();
    mockCamera.manipulator.ImageManipulator.manipulate = () => ({ release() {}, renderAsync: () => wait.then(() => Promise.reject(new Error('x'))) });
    await choose();
    await screen.findByText('Adding the photo…');
    await tap('Save expense');
    await waitFor(async () => expect(await payments(w)).toHaveLength(1));
    await open();
    await screen.findByText(NOT_IN);
    screen.getByText("This photo couldn't be read. Try again, or choose another one.");
    await press('Done');
    await closed();
    expect(await payments(w)).toHaveLength(1);
  });

  test('gone from the screen (Back) during the save: the photo still goes with its payment', async () => {
    const w = await mount();
    await type('5');
    await choose();
    await screen.findByRole('button', { name: 'Photo' });
    const { open, wait } = gate();
    const real = w.s.addTransaction;
    jest.spyOn(w.s, 'addTransaction').mockImplementationOnce((...x) => wait.then(() => real(...x)));
    await tap('Save expense');
    await close();
    await open();
    await waitFor(async () => expect(await receipts(w)).toHaveLength(1));
    expect((await receipts(w))[0].transactionId).toBe((await payments(w))[0].id);
    await flush();
    expect(temps()).toEqual([]);
  });

  test('two taps open one camera', async () => {
    await mount();
    const { open, wait } = gate();
    mockCamera.picker.launchCameraAsync.mockImplementation(() => wait.then(() => mockCamera.cancelled));
    await press(ADD);
    const { onClick } = button('Take a photo').props;
    await act(async () => {
      onClick(touch);
      onClick(touch);
    });
    await flush();
    await open();
    await flush();
    expect(mockCamera.picker.launchCameraAsync).toHaveBeenCalledTimes(1);
    button(ADD); // cancelled: as before
  });

  test('goes with a split payment, not with its parts', async () => {
    const w = await mount();
    await type('9', '000');
    await choose();
    await screen.findByRole('button', { name: 'Photo' });
    await press('Split');
    for (const part of [1, 2]) {
      await press(new RegExp(`^Part ${part} category`));
      await fireEvent.changeText(screen.getByLabelText('Search categories'), 'Groceries');
      await press('Groceries');
    }
    await press('Split evenly');
    await press('Done');
    await press('Save expense');
    await closed();
    expect(await w.repo.list('subtransactions')).toHaveLength(2);
    expect(await receipts(w)).toMatchObject([{ transactionId: (await payments(w))[0].id }]);
  });

  test('outlasts a look at Transfer, which says that it keeps no photo', async () => {
    const w = await mount();
    await choose();
    await screen.findByRole('button', { name: 'Photo' });
    await fireEvent.press(screen.getByRole('tab', { name: 'Transfer' }));
    screen.getByText("Photos aren't saved with a transfer or loan.");
    await fireEvent.press(screen.getByRole('tab', { name: 'Income' }));
    await type('5');
    await press('Save income');
    await closed();
    expect(await receipts(w)).toHaveLength(1);
  });
});

describe('with Repeat', () => {
  const turnOnRepeat = async () => {
    await press(/^Repeat, /);
    await press('Every month');
  };
  /** `step` months from now, on that day. */
  const pickDate = async (step: 'Previous month' | 'Next month', times: number, date: string) => {
    await press('Pick a date');
    for (let i = 0; i < times; i++) await press(step);
    await press(date);
  };
  const monthsFromNow = (n: number) => {
    const [y, m] = today().split('-').map(Number);
    return new Date(Date.UTC(y, m - 1 + n, 10)).toISOString().slice(0, 10);
  };

  test('entered on a later day: it says beforehand that the photo is not kept, and offers none', async () => {
    const w = await mount();
    await type('5');
    await choose();
    await screen.findByRole('button', { name: 'Photo' });
    await turnOnRepeat();
    await pickDate('Next month', 1, monthsFromNow(1));
    screen.getByText(/^This payment is entered on .* Add the photo then: it isn't kept now\.$/);
    expect(screen.queryByRole('button', { name: 'Add another photo' })).toBeNull();
    await press('Save expense');
    await closed();
    expect(await payments(w)).toEqual([]);
    expect(await receipts(w)).toEqual([]);
    await close();
    expect(temps()).toEqual([]);
  });

  test('from long ago: the schedule leaves that payment out, so its photo goes with no other one', async () => {
    const w = await mount();
    await type('5');
    await choose();
    await screen.findByRole('button', { name: 'Photo' });
    await turnOnRepeat();
    await pickDate('Previous month', 5, monthsFromNow(-5));
    screen.getByText("With Repeat, a payment from so long ago isn't entered, so its photo isn't kept.");
    await press('Save expense');
    await closed();
    expect((await payments(w)).length).toBeGreaterThan(0);
    expect(await receipts(w)).toEqual([]);
  });

  test('the photo goes with the first payment, which the schedule enters', async () => {
    const w = await mount();
    await type('5');
    await choose();
    await screen.findByRole('button', { name: 'Photo' });
    await turnOnRepeat();
    const repair = breakAdd();
    await press('Save expense');
    await screen.findByText(NOT_IN);
    repair();
    await press('Try again');
    await closed();
    expect(await w.repo.list<ScheduledTransaction>('scheduled_transactions')).toHaveLength(1);
    const [paid, ...more] = await payments(w);
    expect(more).toEqual([]);
    expect(await receipts(w)).toMatchObject([{ transactionId: paid.id }]);
  });

  test('in another currency the schedule fails: the photo is with the payment all the same, and only the schedule is tried again', async () => {
    const w = await mount(async (x) => ({ accountId: x.usd.id }));
    await type('5');
    await choose();
    await screen.findByRole('button', { name: 'Photo' });
    await turnOnRepeat();
    jest.spyOn(w.s, 'createSchedule').mockRejectedValueOnce(new Error('x'));
    jest.spyOn(console, 'warn').mockImplementation(() => {});
    await press('Save expense');
    await screen.findByText("Transaction saved, but the schedule couldn't be saved. Try again.");
    await waitFor(async () => expect(await receipts(w)).toHaveLength(1));
    await press('Save expense');
    await closed();
    expect(await payments(w)).toHaveLength(1);
    expect(await receipts(w)).toHaveLength(1);
    expect(await w.repo.list<ScheduledTransaction>('scheduled_transactions')).toHaveLength(1);
  });
});

describe('a payment that is there', () => {
  test('a photo is added at once, without Save', async () => {
    const w = await mount(withPayment);
    await choose();
    await waitFor(async () => expect(await receipts(w)).toMatchObject([{ transactionId: mockParams.id }]));
    await screen.findByRole('button', { name: 'Photo' });
    await screen.findByText('Kept only on this phone');
    expect(pictures()).toHaveLength(1);
    expect(temps()).toEqual([]);
  });

  test('one that fails says so there, and is tried again there', async () => {
    const w = await mount(withPayment);
    const repair = breakAdd();
    await choose();
    await screen.findByText(PHOTO_NOT_SAVED);
    repair();
    await press('Try adding the photo again');
    await waitFor(async () => expect(await receipts(w)).toHaveLength(1));
    await waitFor(() => expect(screen.queryByText(PHOTO_NOT_SAVED)).toBeNull());
  });

  test('one that failed goes with Save as well', async () => {
    const w = await mount(withPayment);
    const repair = breakAdd();
    await choose();
    await screen.findByText(PHOTO_NOT_SAVED);
    repair();
    await press('Save changes');
    await closed();
    expect(await receipts(w)).toHaveLength(1);
  });

  test('is opened, removed and brought back', async () => {
    const w = await mount(withPhoto);
    await fireEvent.press(await screen.findByRole('button', { name: 'Photo' }));
    const viewer = within(screen.getByTestId('photo-viewer'));
    expect(viewer.getByLabelText('Photo').props.source.uri).toContain('/documents/receipts/');
    await press('Remove photo');
    await screen.findByText('Photo removed');
    expect(screen.queryByTestId('photo-viewer')).toBeNull();
    await waitFor(async () => expect(await receipts(w)).toEqual([]));
    button(ADD);
    await press('Undo removing the photo');
    await screen.findByRole('button', { name: 'Photo' });
    expect(await receipts(w)).toHaveLength(1);
  });

  test('deleted by another device while it is open: the form says so, and no photo is added', async () => {
    const w = await mount(withPayment);
    await act(async () => void (await w.repo.softDelete('transactions', mockParams.id!)));
    await screen.findByText('This transaction no longer exists.');
    expect(await receipts(w)).toEqual([]);
  });

  test('the viewer closes under the app lock, and comes back', async () => {
    await mount(withPhoto);
    await fireEvent.press(await screen.findByRole('button', { name: 'Photo' }));
    await setCovered(true);
    expect(screen.queryByTestId('photo-viewer')).toBeNull();
    await setCovered(false);
    screen.getByTestId('photo-viewer');
  });
});

describe('a picture that can’t be shown', () => {
  test('is not on this phone: says so in the viewer', async () => {
    await mount(async (w) => {
      const p = await withPhoto(w);
      for (const n of pictures()) mockPhone.disk.delete(n);
      return p;
    });
    await fireEvent.press(await screen.findByRole('button', { name: 'Photo, not available' }));
    screen.getByText(PICTURE_WORDS.missing);
  });

  test('takes long: says why; unreachable: Try again looks again', async () => {
    let answer = (_: unknown) => {};
    await mount(async (w) => {
      jest.spyOn(w.store, 'picture').mockImplementation(() => new Promise((r) => (answer = r as never)));
      return withPhoto(w);
    });
    await fireEvent.press(await screen.findByRole('button', { name: 'Photo, loading' }));
    screen.getByText(PICTURE_WORDS.loading);
    await flush(4100);
    screen.getByText(PICTURE_WORDS.slow);
    await act(async () => answer({ state: 'unreachable' }));
    screen.getByText(PICTURE_WORDS.unreachable);
    await press('Try again');
    screen.getByText(PICTURE_WORDS.loading);
    await act(async () => answer({ state: 'ready', uri: 'file:///x.jpg' }));
    expect(within(screen.getByTestId('photo-viewer')).getByLabelText('Photo').props.source).toEqual({ uri: 'file:///x.jpg' });
  }, 10_000);

  test('an address that stopped working is looked up once more, not for ever', async () => {
    let n = 0;
    const w = await mount(async (x) => {
      jest.spyOn(x.store, 'picture').mockImplementation(async () => ({ state: 'ready', uri: `blob:${++n}` }));
      return withPhoto(x);
    });
    await fireEvent.press(await screen.findByRole('button', { name: 'Photo' }));
    const image = () => within(screen.getByTestId('photo-viewer')).getByLabelText('Photo');
    const first = image().props.source.uri;
    await fireEvent(image(), 'error');
    expect(image().props.source.uri).not.toBe(first);
    const calls = (w.store.picture as jest.Mock).mock.calls.length;
    await fireEvent(image(), 'error');
    screen.getByText(PICTURE_WORDS.broken);
    expect((w.store.picture as jest.Mock).mock.calls).toHaveLength(calls);
  });
});

describe('the camera is refused', () => {
  test('once: plain words, asked again at the next tap, and a photo can still be chosen', async () => {
    const w = await mount(withPayment);
    mockCamera.picker.requestCameraPermissionsAsync.mockResolvedValueOnce({ granted: false, canAskAgain: true });
    await choose('Take a photo');
    await screen.findByText(/Tap Take a photo to be asked again/);
    await press('Choose a photo');
    await waitFor(async () => expect(await receipts(w)).toHaveLength(1));
  });

  test('for good: the way to the settings', async () => {
    const open = jest.spyOn(Linking, 'openSettings').mockResolvedValue();
    await mount();
    mockCamera.picker.requestCameraPermissionsAsync.mockResolvedValue({ granted: false, canAskAgain: false });
    await choose('Take a photo');
    await screen.findByText(/open Permissions, then Camera, and allow it/);
    await press('Open settings');
    expect(open).toHaveBeenCalled();
    expect(mockCamera.picker.launchCameraAsync).not.toHaveBeenCalled();
  });
});

test('what a closed app left of a photo is deleted at the next start, and given to no payment', async () => {
  mockCamera.put('ImagePicker', jpeg(9));
  const w = await mount(withPayment);
  await waitFor(() => expect(temps()).toEqual([]));
  expect(await receipts(w)).toEqual([]);
  button(ADD);
});
