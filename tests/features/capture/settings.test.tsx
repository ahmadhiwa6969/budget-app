// Every app, account and message wording in this file is invented. None of them shows how a real payment app writes.
import React from 'react';
import { AppState, BackHandler, DeviceEventEmitter, Linking, StyleSheet } from 'react-native';
import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react-native';
import { captureStore } from '../../../src/data/captureStore';
import type { Repository } from '../../../src/data/repository';
import type { CaptureApp, CaptureRule } from '../../../src/domain/capture/types';
import type { Account } from '../../../src/domain/types';
import { CaptureSettingsScreen } from '../../../src/features/capture/CaptureSettingsScreen';
import { type CaptureTarget, isLikelyPaymentApp, useCaptureItems, useCaptureTarget } from '../../../src/features/capture/useCapture';
import { DataProvider, useDataReady, useRepo } from '../../../src/features/data';
import { SessionProvider } from '../../../src/features/session';
import type { CaptureAppStats, CaptureStatus, LauncherApp } from '../../../src/platform/notificationCapture';
import { item, rule } from '../../support/capture';
import { testDeviceDb } from '../../support/sessionFakes';

/** The phone as the native module shows it. */
const mockPhone = {
  status: {} as CaptureStatus,
  launcher: [] as LauncherApp[] | null,
  enable: jest.fn(),
  clear: jest.fn(),
  read: jest.fn(),
  openAccess: jest.fn(),
};
jest.mock('../../../src/platform/notificationCapture', () => ({
  captureAvailable: true,
  captureStatus: async () => {
    mockPhone.read();
    return mockPhone.status;
  },
  listLauncherApps: async () => {
    if (mockPhone.launcher === null) throw new Error('technical');
    return mockPhone.launcher;
  },
  enableCapture: async (pkgs: string[]) => mockPhone.enable(pkgs),
  clearNativeCapture: async () => mockPhone.clear(),
  openNotificationAccess: async () => mockPhone.openAccess(),
  readCaptureQueue: async () => [],
  ackCaptureQueue: async () => {},
}));
jest.mock('../../../src/platform/fx', () => ({ fetchLiveRates: jest.fn(async () => ({})) }));
const mockBack = jest.fn();
jest.mock('expo-router', () => {
  const R = jest.requireActual('react');
  return {
    ...jest.requireActual('expo-router'),
    useRouter: () => ({ back: mockBack, push: jest.fn() }),
    useFocusEffect: (cb: () => void) => R.useEffect(() => cb(), [cb]),
  };
});

const stats = (pkg: string, o: Partial<CaptureAppStats> = {}): CaptureAppStats => ({
  pkg, installed: true, lastAt: null, code: 0, noAmount: 0, other: 0, ...o,
});
const setStatus = (o: Partial<CaptureStatus>) => (mockPhone.status = { ...mockPhone.status, ...o });
/** As on Android: the memory changes, the file does not, and the marker says that the clear did not finish. */
const failClear = () => {
  setStatus({ enabled: false, connected: false, clearPending: true, apps: [] });
  throw new Error('storage');
};
const FIB: LauncherApp = { pkg: 'com.firstiraqibank.personal', label: 'FIB' };
const FAST: LauncherApp = { pkg: 'com.example.fast', label: 'My FastPay' };
const NOTES: LauncherApp = { pkg: 'com.example.notes', label: 'Notes' };
const chosen = (a: LauncherApp, iqd: string | null, usd: string | null = null): CaptureApp => ({
  pkg: a.pkg, label: a.label, iqdAccountId: iqd, usdAccountId: usd,
});

let appState: (s: string) => void;
let openSettings: jest.SpyInstance;
beforeEach(() => {
  jest.clearAllMocks();
  mockPhone.launcher = [NOTES, FAST, FIB];
  mockPhone.status = {
    unsupported: null, enabled: false, granted: false, connected: false, sdk: 35, smsApp: null, smsAppUnknown: false,
    clearPending: false, accessPage: 'own', apps: [],
  };
  mockPhone.enable.mockImplementation((pkgs: string[]) => {
    setStatus({ enabled: true, apps: pkgs.map((p) => mockPhone.status.apps.find((a) => a.pkg === p) ?? stats(p)) });
  });
  mockPhone.clear.mockImplementation(() => void setStatus({ enabled: false, connected: false, clearPending: false, apps: [] }));
  mockPhone.openAccess.mockReturnValue('own');
  openSettings = jest.spyOn(Linking, 'openSettings').mockResolvedValue(undefined);
  const listeners = new Set<(s: string) => void>();
  jest.spyOn(AppState, 'addEventListener').mockImplementation((type: string, cb: any) => {
    if (type === 'change') listeners.add(cb);
    return { remove: () => listeners.delete(cb) } as any;
  });
  appState = (s) => listeners.forEach((cb) => cb(s));
});
afterEach(() => jest.restoreAllMocks());

/** Back from Android's settings, where `o` changed. */
const comeBack = (o: Partial<CaptureStatus> = {}) =>
  act(async () => {
    setStatus(o);
    appState('active');
  });

type Out = { repo?: Repository; target?: CaptureTarget | null; items?: unknown[] };
function Ready({ out, children }: { out: Out; children: () => React.ReactNode }) {
  return useDataReady() ? <Probe out={out}>{children}</Probe> : null;
}
function Probe({ out, children }: { out: Out; children: () => React.ReactNode }) {
  out.repo = useRepo();
  out.target = useCaptureTarget();
  out.items = useCaptureItems();
  return <>{children()}</>;
}

/** Accounts: Card, Wallet and Old (closed) in IQD, Dollars in USD, Euros, and a loan. */
async function mount({ apps = [], rules = [] }: { apps?: CaptureApp[]; rules?: CaptureRule[] } = {}) {
  const out: Out = {};
  const device = testDeviceDb({ 'budget.id': 'b1' });
  let isReady = false;
  const ui = () => (isReady ? <CaptureSettingsScreen /> : null);
  const tree = () => (
    <SessionProvider client={null} deviceDb={device}>
      <DataProvider>
        <Ready out={out}>{ui}</Ready>
      </DataProvider>
    </SessionProvider>
  );
  const r = await render(tree());
  await waitFor(() => expect(out.repo).toBeDefined());
  const repo = out.repo!;
  const store = captureStore(device.opened[0]);
  const account = (id: string, o: Partial<Account> = {}) =>
    repo.upsert<Account>('accounts', { id, name: id, type: 'card', currency: 'IQD', closed: false, sort: 0, icon: null, ...o });
  await act(async () => {
    await account('Card');
    await account('Wallet', { sort: 1 });
    await account('Old', { closed: true });
    await account('Dollars', { currency: 'USD' });
    await account('Euros', { currency: 'EUR' });
    await account('Loan', { type: 'liability' });
    if (apps.length > 0) await store.saveApps(apps);
    for (const x of rules) await store.saveRule(x);
  });
  isReady = true;
  await r.rerender(tree());
  await screen.findByRole('header', { name: 'Payment capture' });
  return { ...r, out, store, account };
}
/** On, allowed and connected, for these apps. */
const mountOn = (apps: CaptureApp[] = [chosen(FIB, 'Card')], status: Partial<CaptureStatus> = {}, rules: CaptureRule[] = []) => {
  setStatus({ enabled: true, granted: true, connected: true, apps: apps.map((a) => stats(a.pkg)), ...status });
  return mount({ apps, rules });
};

const button = (name: string | RegExp) => screen.getByRole('button', { name });
const press = async (name: string) => fireEvent.press(await screen.findByRole('button', { name }));
const tick = async (name: string) => fireEvent.press(await screen.findByRole('checkbox', { name }));
const isDisabled = (name: string) => button(name).props.accessibilityState?.disabled === true;
const names = (role: 'checkbox' | 'button') => screen.getAllByRole(role).map((n) => n.props.accessibilityLabel);

const CONSENT = [
  'Before you turn this on',
  'Android will let Budget see all notifications. Budget ignores every app except the ones you choose here.',
  'Messages that look like login or one-time codes are not kept. Other numbers, such as card numbers, are hidden before a message is saved.',
  'Messages stay on this phone for up to 30 days. They are never synced or exported.',
  'The payment itself (amount, date, shop, account) is saved to your budget and syncs like any other transaction.',
  'Capture can miss payments, so keep checking your balances.',
];

/** Set up as far as the accounts of FIB. */
async function toAccounts() {
  await press('Set up');
  await press('Choose apps');
  await tick('FIB');
  await press('Continue');
}

describe('setting it up', () => {
  test('off: Set up shows the consent text; nothing is enabled until Turn on', async () => {
    const { store } = await mount();
    expect(await screen.findByText('Add payments automatically')).toBeTruthy();
    expect(
      screen.getByText('Budget can read notifications from the payment apps you choose and add the payments for you to approve.'),
    ).toBeTruthy();
    expect(screen.queryByText(CONSENT[0])).toBeNull();
    await press('Set up');
    for (const line of CONSENT) expect(screen.getByText(line)).toBeTruthy();
    await press('Choose apps');
    await tick('FIB');
    await press('Continue');
    await press('FIB, IQD account: Card');
    expect(mockPhone.enable).not.toHaveBeenCalled();
    expect(mockPhone.openAccess).not.toHaveBeenCalled();
    expect(await store.apps()).toEqual([]);
    await press('Turn on');
    await waitFor(() => expect(mockPhone.enable).toHaveBeenCalledWith([FIB.pkg]));
    expect(await screen.findByText('Allow notification access')).toBeTruthy();
  });

  test('picker: likely apps first, the messages-app note, several can be chosen', async () => {
    await mount();
    await press('Set up');
    await press('Choose apps');
    expect(await screen.findByText('Choose your payment apps')).toBeTruthy();
    expect(screen.getByText("Your messages app can't be chosen, because it receives codes and private messages.")).toBeTruthy();
    await screen.findByText('LIKELY PAYMENT APPS');
    expect(screen.getByText('ALL APPS')).toBeTruthy();
    expect(names('checkbox')).toEqual(['My FastPay', 'FIB', 'Notes']);
    expect(isDisabled('Continue')).toBe(true);
    await tick('FIB');
    await tick('Notes');
    await tick('My FastPay');
    await tick('Notes');
    const states = screen.getAllByRole('checkbox').map((n) => n.props.accessibilityState.checked);
    expect(states).toEqual([true, true, false]);
    await press('Continue');
    expect(screen.getByText('Which account does FIB use?')).toBeTruthy();
    expect(screen.getByText('Which account does My FastPay use?')).toBeTruthy();
    expect(screen.queryByText('Which account does Notes use?')).toBeNull();
  });

  test('picker: a list that cannot be read is not shown as empty, and can be tried again', async () => {
    mockPhone.launcher = null;
    await mount();
    await press('Set up');
    await press('Choose apps');
    expect(await screen.findByText('The apps on this phone could not be listed.')).toBeTruthy();
    expect(screen.queryByText('No apps match.')).toBeNull();
    mockPhone.launcher = [FIB];
    await press('Try again');
    expect(await screen.findByRole('checkbox', { name: 'FIB' })).toBeTruthy();
  });

  test('picker: a long list can be searched, and what was chosen stays chosen', async () => {
    mockPhone.launcher = [FIB, ...Array.from({ length: 150 }, (_, i) => ({ pkg: `com.example.a${i}`, label: `Tool ${i}` }))];
    await mount();
    await press('Set up');
    await press('Choose apps');
    await tick('FIB');
    await fireEvent.changeText(screen.getByLabelText('Search apps'), ' TOOL 149');
    expect(names('checkbox')).toEqual(['Tool 149']);
    await tick('Tool 149');
    await fireEvent.changeText(screen.getByLabelText('Search apps'), 'zzz');
    expect(screen.getByText('No apps match.')).toBeTruthy();
    await press('Continue');
    expect(screen.getByText('Which account does FIB use?')).toBeTruthy();
    expect(screen.getByText('Which account does Tool 149 use?')).toBeTruthy();
  });

  test('picker: Continue stays above the keyboard, and the first tap on an app counts', async () => {
    await mount();
    await press('Set up');
    await press('Choose apps');
    const lift = () => (StyleSheet.flatten(screen.getByTestId('capture-apps').props.style) as any).paddingBottom ?? 0;
    expect(lift()).toBe(0);
    await act(async () => {
      DeviceEventEmitter.emit('keyboardDidShow', { endCoordinates: { height: 252, screenX: 0, screenY: 500, width: 360 } });
    });
    expect(lift()).toBe(252);
    expect(screen.queryByText('Choose your payment apps')).toBeNull(); // room for the apps found
    expect(screen.getByLabelText('Search apps')).toBeTruthy();
    expect(screen.getByTestId('capture-app-list').props.keyboardShouldPersistTaps).toBe('handled');
    await act(async () => {
      DeviceEventEmitter.emit('keyboardDidHide', { endCoordinates: { height: 0, screenX: 0, screenY: 752, width: 360 } });
    });
    expect(lift()).toBe(0);
  });

  test('picker: two apps with the same name can be told apart', async () => {
    mockPhone.launcher = [FIB, { pkg: 'com.example.other', label: 'FIB' }];
    await mount();
    await press('Set up');
    await press('Choose apps');
    await screen.findByText('LIKELY PAYMENT APPS');
    expect(names('checkbox')).toEqual([`FIB, ${FIB.pkg}`, 'FIB, com.example.other']);
  });

  test('accounts: only open on-budget accounts of that currency; Turn on needs one account per app', async () => {
    const { store } = await mount();
    await press('Set up');
    await press('Choose apps');
    await tick('FIB');
    await tick('My FastPay');
    await press('Continue');
    expect(names('button').filter((n) => n?.startsWith('FIB, '))).toEqual([
      'FIB, IQD account: Card', 'FIB, IQD account: Wallet', 'FIB, IQD account: None', 'FIB, USD account: Dollars', 'FIB, USD account: None',
    ]);
    expect(isDisabled('Turn on')).toBe(true);
    expect(screen.getByText('Choose at least one account for each app.')).toBeTruthy();
    await press('FIB, IQD account: Card');
    expect(isDisabled('Turn on')).toBe(true);
    await press('My FastPay, USD account: Dollars');
    expect(isDisabled('Turn on')).toBe(false);
    await press('Turn on');
    await waitFor(() => expect(mockPhone.enable).toHaveBeenCalledWith([FIB.pkg, FAST.pkg]));
    expect(await store.apps()).toEqual([chosen(FIB, 'Card'), chosen(FAST, null, 'Dollars')]);
    expect(await screen.findByText('Allow notification access')).toBeTruthy();
    expect(mockPhone.clear).toHaveBeenCalledTimes(1);
    expect(mockPhone.clear.mock.invocationCallOrder[0]).toBeLessThan(mockPhone.enable.mock.invocationCallOrder[0]);
  });

  test('old messages that cannot be deleted stop it, and the choices stay for another try', async () => {
    mockPhone.clear.mockImplementationOnce(failClear);
    await mount();
    await toAccounts();
    await press('FIB, IQD account: Card');
    await press('Turn on');
    expect(await screen.findByText(/^Payment capture was not turned on, because old messages could not be deleted/)).toBeTruthy();
    expect(mockPhone.enable).not.toHaveBeenCalled();
    await press('Turn on');
    expect(await screen.findByText('Allow notification access')).toBeTruthy();
  });

  test('without an account that can be used, it says what is missing', async () => {
    const { account } = await mount();
    await act(async () => {
      for (const id of ['Card', 'Wallet']) await account(id, { closed: true });
      await account('Dollars', { currency: 'USD', closed: true });
    });
    await toAccounts();
    expect(screen.getByText('Add an account in IQD or USD first.')).toBeTruthy();
    expect(isDisabled('Turn on')).toBe(true);
  });

  test('back goes one step back, by the header and by the button of the phone, and leaving halfway changes nothing', async () => {
    let hardwareBack: () => boolean | null | undefined = () => false;
    jest.spyOn(BackHandler, 'addEventListener').mockImplementation((_e, cb) => {
      hardwareBack = cb as () => boolean;
      return { remove: () => {} };
    });
    const { store } = await mount();
    await toAccounts();
    await press('Back');
    expect(screen.getByRole('checkbox', { name: 'FIB' }).props.accessibilityState.checked).toBe(true);
    let isHandled: unknown;
    await act(async () => void (isHandled = hardwareBack()));
    expect(isHandled).toBe(true);
    expect(screen.getByText(CONSENT[0])).toBeTruthy();
    await press('Back');
    expect(button('Set up')).toBeTruthy();
    expect(hardwareBack()).toBe(false);
    expect(mockBack).not.toHaveBeenCalled();
    await press('Back');
    expect(mockBack).toHaveBeenCalledTimes(1);
    expect(mockPhone.enable).not.toHaveBeenCalled();
    expect(await store.apps()).toEqual([]);
  });

  test('coming back from another app in the middle keeps the step and the choices', async () => {
    await mount();
    await toAccounts();
    await press('FIB, IQD account: Card');
    await comeBack();
    expect(button('FIB, IQD account: Card').props.accessibilityState.selected).toBe(true);
    expect(isDisabled('Turn on')).toBe(false);
  });
});

describe('access', () => {
  const RESTRICTED = [
    'If Android says "Restricted setting"', '1. Tap OK.', '2. Tap Open app info below.',
    '3. Tap ⋮ at the top right, then Allow restricted settings.', '4. Come back here and tap Open Android settings again.',
    'Android asks this for apps installed outside the Play Store. The wording can differ on your phone.',
  ];

  test('restricted-setting steps on SDK 33+, not on 32; buttons call openNotificationAccess and Linking.openSettings', async () => {
    const { unmount } = await mountOn(undefined, { granted: false, connected: false, sdk: 33 });
    expect(await screen.findByText('Allow notification access')).toBeTruthy();
    for (const line of RESTRICTED) expect(screen.getByText(line)).toBeTruthy();
    expect(screen.queryByText('Capture is on')).toBeNull();
    await press('Open Android settings');
    expect(mockPhone.openAccess).toHaveBeenCalledTimes(1);
    await press('Open app info');
    expect(openSettings).toHaveBeenCalledTimes(1);
    await unmount();

    await mountOn(undefined, { granted: false, connected: false, sdk: 32 });
    expect(await screen.findByText('Allow notification access')).toBeTruthy();
    for (const line of RESTRICTED) expect(screen.queryByText(line)).toBeNull();
    expect(screen.queryByRole('button', { name: 'Open app info' })).toBeNull();
  });

  test('the words fit the page that the button opens', async () => {
    const OWN = 'Turn on "Allow notification access" for Budget.';
    const LIST = 'Find Budget in the list and turn it on.';
    await mountOn(undefined, { granted: false, connected: false, accessPage: 'own' });
    expect(await screen.findByText(OWN)).toBeTruthy();
    expect(screen.queryByText(LIST)).toBeNull();
    // Budget's own page was refused, so the list opened.
    mockPhone.openAccess.mockImplementation(() => {
      setStatus({ accessPage: 'list' });
      return 'list';
    });
    await press('Open Android settings');
    expect(await screen.findByText(LIST)).toBeTruthy();
    expect(screen.queryByText(OWN)).toBeNull();
  });

  test('a wrong app or account can be changed before access is given', async () => {
    const { store } = await mountOn(undefined, { granted: false, connected: false });
    await press('Change apps and accounts');
    await press('Continue');
    await press('FIB, IQD account: Wallet');
    await press('Save');
    expect(await screen.findByText('Allow notification access')).toBeTruthy();
    expect(await store.apps()).toEqual([chosen(FIB, 'Wallet')]);
  });

  test('a phone without that settings page says where to look', async () => {
    mockPhone.openAccess.mockReturnValue(null);
    await mountOn(undefined, { granted: false, connected: false });
    await press('Open Android settings');
    expect(
      await screen.findByText('Budget could not open that page. In Android\'s settings, search for "notification access" and find Budget there.'),
    ).toBeTruthy();
  });

  test('returning to the app re-reads the status and shows Capture is on', async () => {
    await mountOn(undefined, { granted: false, connected: false });
    await screen.findByText('Allow notification access');
    await comeBack();
    expect(screen.getByText('Allow notification access')).toBeTruthy();
    await comeBack({ granted: true, connected: true });
    expect(await screen.findByText('Capture is on')).toBeTruthy();
    expect(screen.queryByText('Allow notification access')).toBeNull();
  });

  test('access taken away later: the step comes back, and it never says that it is on', async () => {
    await mountOn();
    await screen.findByText('Capture is on');
    await comeBack({ granted: false, connected: false });
    expect(await screen.findByText('Allow notification access')).toBeTruthy();
    expect(screen.queryByText('Capture is on')).toBeNull();
    expect(button('Turn off')).toBeTruthy();
  });

  test('while Android connects the listener it says so, and finds out by itself', async () => {
    jest.useFakeTimers();
    try {
      await mountOn(undefined, { connected: false });
      expect(await screen.findByText('Waiting for Android')).toBeTruthy();
      expect(button('Open Android settings')).toBeTruthy();
      setStatus({ connected: true });
      await act(async () => void (await jest.advanceTimersByTimeAsync(2_500)));
      expect(await screen.findByText('Capture is on')).toBeTruthy();
    } finally {
      jest.useRealTimers();
    }
  });

  test('what is read meanwhile shows by itself while the page is open, and only then', async () => {
    jest.useFakeTimers();
    try {
      const { unmount } = await mountOn(undefined, { apps: [stats(FIB.pkg)] });
      expect(await screen.findByText('Nothing read yet. Only payments from now on are read.')).toBeTruthy();
      setStatus({ apps: [stats(FIB.pkg, { lastAt: new Date(2025, 5, 3, 9, 7).getTime(), code: 1 })] });
      await act(async () => void (await jest.advanceTimersByTimeAsync(2_500)));
      expect(screen.getByText('Last read 3 Jun 2025 09:07')).toBeTruthy();
      expect(screen.getByText('1 not kept: looked like a code')).toBeTruthy();
      setStatus({ connected: false });
      await act(async () => void (await jest.advanceTimersByTimeAsync(2_500)));
      expect(screen.getByText('Waiting for Android')).toBeTruthy();
      await unmount();
      const reads = mockPhone.read.mock.calls.length;
      await jest.advanceTimersByTimeAsync(10_000);
      expect(mockPhone.read.mock.calls.length).toBe(reads);
    } finally {
      jest.useRealTimers();
    }
  });

  test('a page that is off reads nothing by itself', async () => {
    jest.useFakeTimers();
    try {
      await mount();
      const reads = mockPhone.read.mock.calls.length;
      await act(async () => void (await jest.advanceTimersByTimeAsync(10_000)));
      expect(mockPhone.read.mock.calls.length).toBe(reads);
    } finally {
      jest.useRealTimers();
    }
  });
});

describe('on', () => {
  test('last read, counts, learned messages with Forget, battery hint', async () => {
    const at = new Date(2025, 5, 3, 9, 7).getTime();
    const { store } = await mountOn(
      [chosen(FIB, 'Card', 'Dollars'), chosen(FAST, 'Wallet')],
      { apps: [stats(FIB.pkg, { lastAt: at, code: 2, noAmount: 3, other: 4 }), stats(FAST.pkg)] },
      [rule({ id: 'r1', pkg: FIB.pkg, shape: 'paid {IQD} at {name} ref #' }), rule({ id: 'r2', pkg: FAST.pkg, shape: 'moved {IQD}', action: 'move_out' })],
    );
    expect(await screen.findByText('Capture is on')).toBeTruthy();
    const fib = within(screen.getByTestId(`capture-app-${FIB.pkg}`));
    for (const line of [
      'FIB', 'IQD account: Card', 'USD account: Dollars', 'Last read 3 Jun 2025 09:07', '2 not kept: looked like a code', '3 not kept: no amount found',
      '4 not kept: too long or too many waiting',
    ])
      expect(fib.getByText(line)).toBeTruthy();
    const fast = within(screen.getByTestId(`capture-app-${FAST.pkg}`));
    expect(fast.getByText('Nothing read yet. Only payments from now on are read.')).toBeTruthy();
    expect(fast.queryByText(/not kept/)).toBeNull();
    expect(fast.queryByText(/USD account/)).toBeNull();
    expect(
      screen.getByText(
        "Not seeing payments? Check that the app shows notifications, and set Budget's battery use to Unrestricted in Android's app settings.",
      ),
    ).toBeTruthy();
    await press('Open app info');
    expect(openSettings).toHaveBeenCalledTimes(1);

    expect(screen.getByText('LEARNED MESSAGES')).toBeTruthy();
    expect(screen.getByText('FIB · Spent')).toBeTruthy();
    expect(screen.getByText('paid {IQD} at {name} ref #')).toBeTruthy();
    expect(screen.getByText('My FastPay · Moved to another account')).toBeTruthy();
    await press('Forget FIB · Spent: paid {IQD} at {name} ref #');
    await waitFor(() => expect(screen.queryByText('FIB · Spent')).toBeNull());
    expect((await store.rules()).map((r) => r.id)).toEqual(['r2']);
  });

  test('nothing learned: no empty list', async () => {
    await mountOn();
    await screen.findByText('Capture is on');
    expect(screen.queryByText('LEARNED MESSAGES')).toBeNull();
  });

  test('a waiting message never shows its text here', async () => {
    const { store, out } = await mountOn();
    await act(async () => void (await store.addItem(item({ pkg: FIB.pkg, text: 'Paid 5,000 IQD at Secret Shop' }))));
    await waitFor(() => expect(out.items).toHaveLength(1));
    expect(screen.queryByText(/Secret Shop/)).toBeNull();
  });

  test('when Android names no messages app, it says that nothing is read and what to do', async () => {
    await mountOn(undefined, { smsAppUnknown: true, smsApp: null });
    expect(await screen.findByText('Nothing is being read')).toBeTruthy();
    expect(
      screen.getByText(
        "Android doesn't say which app is your messages app, so Budget reads nothing: it must never read that one. Choose a default SMS app in Android's settings, under Apps, Default apps. Then come back here.",
      ),
    ).toBeTruthy();
    expect(screen.queryByText('Capture is on')).toBeNull();
    await comeBack({ smsAppUnknown: false, smsApp: 'com.example.sms' });
    expect(await screen.findByText('Capture is on')).toBeTruthy();
  });

  test('an uninstalled app is shown and can be taken out; the only one means that nothing is read', async () => {
    const { store } = await mountOn([chosen(FAST, 'Card')], { apps: [stats(FAST.pkg, { installed: false })] });
    mockPhone.launcher = [FIB, NOTES];
    expect(await screen.findByText('Nothing is being read')).toBeTruthy();
    expect(screen.queryByText('Capture is on')).toBeNull();
    expect(screen.getByText('This app is not installed any more.')).toBeTruthy();
    await press('Change apps and accounts');
    expect(await screen.findByText('CHOSEN BEFORE')).toBeTruthy();
    expect(names('checkbox')).toEqual(['My FastPay, Not in the app list any more', 'FIB', 'Notes']);
    await tick('My FastPay, Not in the app list any more');
    await tick('FIB');
    await press('Continue');
    await press('FIB, IQD account: Card');
    await press('Save');
    expect(await screen.findByText('Capture is on')).toBeTruthy();
    expect(await store.apps()).toEqual([chosen(FIB, 'Card')]);
    expect(mockPhone.clear).not.toHaveBeenCalled();
  });

  test('a chosen app that became the messages app is not read, and says so', async () => {
    await mountOn([chosen(FIB, 'Card'), chosen(FAST, 'Wallet')], { smsApp: FAST.pkg });
    expect(await screen.findByText('Capture is on')).toBeTruthy(); // for FIB
    const fast = within(screen.getByTestId(`capture-app-${FAST.pkg}`));
    expect(fast.getByText("This is your messages app now, so Budget doesn't read it.")).toBeTruthy();
  });

  test('an app that the phone was never told about can be turned on again', async () => {
    await mountOn([chosen(FIB, 'Card'), chosen(FAST, 'Wallet')], { apps: [stats(FIB.pkg)] });
    expect(await screen.findByText('Budget is not reading this app yet.')).toBeTruthy();
    await press('Try again');
    await waitFor(() => expect(mockPhone.enable).toHaveBeenCalledWith([FIB.pkg, FAST.pkg]));
    await waitFor(() => expect(screen.queryByText('Budget is not reading this app yet.')).toBeNull());
  });

  test('an app that was taken out but is still on the list of the phone is shown, and a retry removes it', async () => {
    await mountOn([chosen(FIB, 'Card')], { apps: [stats(FIB.pkg), stats(FAST.pkg)] });
    const text = `This phone may still read an app that you took out: ${FAST.pkg}`;
    expect(await screen.findByText(text)).toBeTruthy();
    await press('Try again');
    await waitFor(() => expect(mockPhone.enable).toHaveBeenCalledWith([FIB.pkg]));
    await waitFor(() => expect(screen.queryByText(text)).toBeNull());
  });

  test('a closed or deleted account is shown and can be replaced', async () => {
    const { store } = await mountOn([chosen(FIB, 'Old', 'gone')]);
    expect(await screen.findByText('Old is closed. Choose another account.')).toBeTruthy();
    expect(screen.getByText('The USD account was deleted. Choose another account.')).toBeTruthy();
    await press('Change apps and accounts');
    await press('Continue');
    expect(screen.getByText('Old is closed. Choose another account.')).toBeTruthy();
    expect(isDisabled('Save')).toBe(true);
    await press('FIB, IQD account: Wallet');
    expect(screen.queryByText('Old is closed. Choose another account.')).toBeNull();
    await press('Save');
    expect(await screen.findByText('IQD account: Wallet')).toBeTruthy();
    expect(await store.apps()).toEqual([chosen(FIB, 'Wallet')]);
  });

  test('closing the account of an app shows at once', async () => {
    const { account } = await mountOn();
    await screen.findByText('IQD account: Card');
    await act(async () => void (await account('Card', { closed: true })));
    expect(await screen.findByText('Card is closed. Choose another account.')).toBeTruthy();
  });
});

describe('turning it off', () => {
  const REMINDER = 'Android still lists Budget under notification access. You can turn that off too.';

  test('Turn off asks first, then clears and shows the Android reminder', async () => {
    const { store } = await mountOn(undefined, {}, [rule({ pkg: FIB.pkg })]);
    await press('Turn off');
    expect(screen.getByText('Turn off payment capture?')).toBeTruthy();
    expect(screen.getByText('This deletes waiting messages and everything Budget learned. Your transactions stay.')).toBeTruthy();
    expect(mockPhone.clear).not.toHaveBeenCalled();
    await press('Cancel');
    expect(screen.queryByText('Turn off payment capture?')).toBeNull();
    expect(screen.getByText('Capture is on')).toBeTruthy();
    expect(mockPhone.clear).not.toHaveBeenCalled();

    await press('Turn off');
    await press('Turn off and delete');
    expect(await screen.findByText(REMINDER)).toBeTruthy();
    expect(screen.queryByText('Turn off payment capture?')).toBeNull();
    expect(button('Set up')).toBeTruthy();
    expect([await store.apps(), await store.rules()]).toEqual([[], []]);
    await press('Open Android settings');
    expect(mockPhone.openAccess).toHaveBeenCalledTimes(1);
    await comeBack({ granted: false });
    await waitFor(() => expect(screen.queryByText(REMINDER)).toBeNull());
  });

  test('C16: when the phone could not be cleared, it says so, does not look off, and can be tried again', async () => {
    await mountOn();
    mockPhone.clear.mockImplementationOnce(failClear);
    await press('Turn off');
    await press('Turn off and delete');
    expect(await screen.findByText('Payment capture could not be turned off completely. Try again.')).toBeTruthy();
    await press('Cancel');
    expect(await screen.findByText('Payment capture is not turned off completely')).toBeTruthy();
    expect(screen.queryByRole('button', { name: 'Set up' })).toBeNull();
    expect(screen.queryByText('Capture is on')).toBeNull();
    await press('Turn off');
    await press('Turn off and delete');
    expect(await screen.findByRole('button', { name: 'Set up' })).toBeTruthy();
  });

  test.each([
    ['the phone started again with the old file', { enabled: true, apps: [stats(FIB.pkg)], clearPending: true }],
    ['the phone started again, already off', { enabled: false, clearPending: true }],
    ['off, but its apps were not erased', { enabled: false, apps: [stats(FIB.pkg)] }],
  ] as [string, Partial<CaptureStatus>][])('C16: opened later, %s: still not turned off', async (_name, status) => {
    setStatus({ granted: true, ...status });
    await mount();
    expect(await screen.findByText('Payment capture is not turned off completely')).toBeTruthy();
    expect(screen.getByText('This phone may still read and keep messages from the apps that were chosen before.')).toBeTruthy();
    expect(screen.queryByRole('button', { name: 'Set up' })).toBeNull();
    await press('Turn off');
    await press('Turn off and delete');
    expect(await screen.findByRole('button', { name: 'Set up' })).toBeTruthy();
  });

  test('C16: an unfinished clear is not shown as on, even with apps in the budget', async () => {
    await mountOn(undefined, { clearPending: true });
    expect(await screen.findByText('Payment capture is not turned off completely')).toBeTruthy();
    expect(screen.queryByText('Capture is on')).toBeNull();
  });

  test('C12, C16: a build without the listener offers Turn off for an unfinished clear', async () => {
    setStatus({ unsupported: 'build', clearPending: true });
    await mount();
    expect(await screen.findByRole('button', { name: 'Turn off' })).toBeTruthy();
  });

  test('C16: left-over learned wording is shown as not turned off, also when the screen is opened later', async () => {
    const { store } = await mount({ rules: [rule({ pkg: FIB.pkg })] });
    expect(await screen.findByText('Payment capture is not turned off completely')).toBeTruthy();
    expect(screen.getByText('Nothing is read any more, but some of what Budget kept is still on this phone.')).toBeTruthy();
    await press('Turn off');
    await press('Turn off and delete');
    expect(await screen.findByRole('button', { name: 'Set up' })).toBeTruthy();
    expect(await store.rules()).toEqual([]);
  });

  test('left on by an earlier budget: only Turn off is offered', async () => {
    await mountOn([], { apps: [stats(FIB.pkg)] });
    expect(await screen.findByText('Payment capture is not turned off completely')).toBeTruthy();
    expect(screen.getByText('This phone may still read and keep messages from the apps that were chosen before.')).toBeTruthy();
    expect(screen.queryByRole('button', { name: 'Set up' })).toBeNull();
    expect(button('Turn off')).toBeTruthy();
  });
});

describe('where it does not work', () => {
  test.each([
    ['web', 'Payment capture works in the Android app.'],
    ['build', 'This version of Budget was built without payment capture.'],
    ['phone', "This phone's Android version doesn't support payment capture."],
  ] as const)('unsupported: %s copy, and nothing to press', async (unsupported, text) => {
    setStatus({ unsupported });
    await mount();
    expect(await screen.findByText(text)).toBeTruthy();
    expect(names('button')).toEqual(['Back']);
  });

  test('C12: a build without the listener still offers Turn off when it was on', async () => {
    const { store } = await mountOn(undefined, { unsupported: 'build', connected: false, granted: false });
    expect(await screen.findByText('This version of Budget was built without payment capture.')).toBeTruthy();
    expect(screen.queryByText('Capture is on')).toBeNull();
    await press('Turn off');
    await press('Turn off and delete');
    await waitFor(() => expect(names('button')).toEqual(['Back']));
    expect(await store.apps()).toEqual([]);
  });

  test('a state that cannot be read is not shown as on or off', async () => {
    await mountOn();
    await screen.findByText('Capture is on');
    mockPhone.read.mockImplementation(() => {
      throw new Error('Paid 5,000 IQD');
    });
    await comeBack();
    expect(await screen.findByText('Budget could not find out whether payment capture is on.')).toBeTruthy();
    expect(screen.queryByText('Capture is on')).toBeNull();
    expect(screen.queryByText(/5,000/)).toBeNull();
    expect(button('Turn off')).toBeTruthy();
    mockPhone.read.mockReset();
    await press('Try again');
    expect(await screen.findByText('Capture is on')).toBeTruthy();
  });
});

test('useCaptureTarget gives the open budget; useCaptureItems follows the stored messages', async () => {
  const { out, store } = await mount();
  expect(out.target).toMatchObject({ budgetId: 'b1', repo: out.repo });
  expect(out.items).toEqual([]);
  await act(async () => void (await store.addItem(item({ status: 'check' }))));
  await waitFor(() => expect(out.items).toEqual([item({ status: 'check' })]));
});

test('likely payment apps are found by package or by name', () => {
  const likely = (label: string, pkg = 'com.example.x') => isLikelyPaymentApp({ pkg, label });
  for (const pkg of ['com.firstiraqibank.personal', 'com.sslwireless.fastpay', 'iq.qicard.qipay.prod']) expect(likely('X', pkg)).toBe(true);
  for (const label of ['FIB', 'fib personal', 'First Iraqi Bank', 'FastPay', 'SuperQi', 'Qi Card', 'My QI']) expect(likely(label)).toBe(true);
  for (const label of ['Notes', 'Qibla', 'Iraqi News', 'Fast Food']) expect(likely(label)).toBe(false);
});

test('the title of a screen wraps in large text', async () => {
  await mount();
  const { flex } = StyleSheet.flatten(screen.getByRole('header', { name: 'Payment capture' }).props.style) as { flex?: number };
  expect(flex).toBe(1);
});
