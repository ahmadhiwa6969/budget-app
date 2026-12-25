// The keyboard lies over the app's edge-to-edge window, so every full screen with a field gives up that much room itself.
import React from 'react';
import { AppState, DeviceEventEmitter, Keyboard, Platform, ScrollView, StyleSheet, Text, TextInput, View } from 'react-native';
import { act, fireEvent, renderRouter, screen, waitFor, within } from 'expo-router/testing-library';
import { fakeSupabase, testDeviceDb } from '../support/sessionFakes';

const BOTTOM = 48;
const KEYBOARD = 252;
let mockDriver: any = null;

jest.mock('react-native-safe-area-context', () => {
  const lib = require('react-native-safe-area-context/jest/mock').default;
  const { createElement } = require('react');
  const metrics = { frame: { x: 0, y: 0, width: 360, height: 640 }, insets: { top: 24, bottom: 48, left: 0, right: 0 } };
  return {
    ...lib,
    initialWindowMetrics: metrics,
    useSafeAreaInsets: () => metrics.insets,
    SafeAreaProvider: ({ children }: any) => createElement(lib.SafeAreaProvider, { initialMetrics: metrics }, children),
  };
});
let mockDims = { width: 360, height: 640, scale: 1, fontScale: 1 };
jest.mock('react-native/Libraries/Utilities/useWindowDimensions', () => ({ __esModule: true, default: () => mockDims }));
jest.mock('../../src/platform/supabase', () => ({ supabase: null, isSupabaseConfigured: false }));
jest.mock('../../src/data/deviceDb', () => ({
  get deviceDbDriver() {
    return mockDriver;
  },
}));
jest.mock('../../src/platform/widgets', () => ({ widgetsAvailable: false, clearAll: jest.fn(async () => {}) }));
jest.mock('../../src/platform/fx', () => ({ fetchLiveRates: jest.fn(async () => ({ USD: 1_310_000 })) }));
jest.mock('expo-local-authentication', () => ({
  SecurityLevel: { NONE: 0 },
  getEnrolledLevelAsync: jest.fn(async () => 0),
  authenticateAsync: jest.fn(async () => ({ success: true })),
}));

import { createServices } from '../../src/data/services';
import { today } from '../../src/data/serviceUtils';
import { createSqliteRepository } from '../../src/data/sqliteRepository';
import type { Category } from '../../src/domain/types';
import { AuthForm } from '../../src/features/AuthForm';
import { initialDraft } from '../../src/features/onboarding/draft';
import { NameStep } from '../../src/features/onboarding/NameStep';
import { RateStep } from '../../src/features/onboarding/RateStep';
import { SessionProvider } from '../../src/features/session';
import { KeyboardSpace, Sheet } from '../../src/ui/components';
import { theme } from '../../src/ui/theme';

const show = (height = KEYBOARD) =>
  act(async () => {
    DeviceEventEmitter.emit('keyboardDidShow', { endCoordinates: { height, screenX: 0, screenY: 640 - height, width: 360 } });
  });
const hide = () =>
  act(async () => {
    DeviceEventEmitter.emit('keyboardDidHide', { endCoordinates: { height: 0, screenX: 0, screenY: 640, width: 360 } });
  });

const ids: Record<'account' | 'category' | 'schedule' | 'favourite' | 'payment', string> = { payment: '', account: '', category: '', schedule: '', favourite: '' };
let hasFavourite = false;
const seed = async (db: any) => {
  const repo = createSqliteRepository(db, 'b1');
  const s = createServices(repo, () => 1000);
  await s.seedBudget('Home', ['Groceries']);
  const cash = await s.createAccount({ name: 'Cash', type: 'cash', currency: 'IQD', startingBalance: 500_000 });
  await s.createAccount({ name: 'Bank', type: 'card', currency: 'IQD', startingBalance: 0 });
  ids.account = cash.id;
  ids.category = (await repo.list<Category>('categories')).find((c) => c.name === 'Groceries')!.id;
  ids.payment = (await s.addTransaction({ accountId: cash.id, date: today(), amount: -7_000, categoryId: ids.category })).id;
  await s.saveShortcut({ name: 'Top up', fromAccountId: cash.id, toAccountId: cash.id, amount: 1000, fee: null });
  if (hasFavourite)
    ids.favourite = (await s.saveFavourite({ name: 'Taxi', mode: 'expense', amount: 3000, accountId: cash.id, payeeId: null, categoryId: null, memo: null })).id;
  const schedule = await s.createSchedule({
    accountId: cash.id,
    categoryId: ids.category,
    payeeName: 'Landlord',
    name: null,
    amount: -5000,
    rule: { freq: 'month', every: 1 },
    startDate: today(),
    remind: 'none' as never,
  });
  ids.schedule = schedule.id;
};
const routes = () => ({
  _layout: require('../../app/_layout').default,
  index: require('../../app/index').default,
  add: require('../../app/add').default,
  search: require('../../app/search').default,
  'settings/rates': require('../../app/settings/rates').default,
  'favourite/[id]': require('../../app/favourite/[id]').default,
  'schedule/[id]': require('../../app/schedule/[id]').default,
  'category/[id]': require('../../app/category/[id]').default,
  '(tabs)/_layout': require('../../app/(tabs)/_layout').default,
  '(tabs)/plan': require('../../app/(tabs)/plan').default,
  '(tabs)/accounts/_layout': require('../../app/(tabs)/accounts/_layout').default,
  '(tabs)/accounts/index': require('../../app/(tabs)/accounts/index').default,
  '(tabs)/accounts/[id]': require('../../app/(tabs)/accounts/[id]').default,
  '(tabs)/reports': require('../../app/(tabs)/reports').default,
  '(tabs)/more': require('../../app/(tabs)/more').default,
});

/** Opens an app route; `url` may use the seeded ids, so the app starts on Plan first. */
async function open(url: () => string) {
  mockDriver = testDeviceDb({ 'budget.id': 'b1' }, seed);
  await renderRouter(routes(), { initialUrl: '/plan' });
  await screen.findByRole('button', { name: 'Add transaction' });
  if (url() === '/plan') return;
  const { router } = require('expo-router');
  await act(async () => router.push(url()));
}
// renderRouter switches to fake timers.
/** A screen without the app around it. */
const alone = (ui: () => React.ReactElement) => renderRouter({ index: ui }, { initialUrl: '/' });

const button = (name: string) => () => screen.getByRole('button', { name });
const field = (label: string) => () => screen.findByLabelText(label);
const noop = () => {};

/** What is on the screen: every element's props that show, without the objects a tree also carries. */
const shown = () =>
  JSON.stringify(screen.toJSON(), (key, v) => (key === '' || typeof v !== 'object' || v === null || Array.isArray(v) || Object.getPrototypeOf(v) === Object.prototype || key === 'children' ? (/^(value|navigation|route|descriptor)/.test(key) && typeof v === 'object' ? undefined : v) : undefined));

/** All the bottom padding around a node: what keeps it clear of the window's bottom edge. */
function below(node: any): number {
  let sum = 0;
  for (let p = node.parent; p; p = p.parent) {
    if (typeof p.type !== 'string') continue;
    const v = (StyleSheet.flatten(p.props.style) as any)?.paddingBottom;
    if (typeof v === 'number') sum += v;
  }
  return sum;
}

const setOS = (os: string) => jest.replaceProperty(Platform, 'OS', os as typeof Platform.OS);
beforeEach(() => {
  mockDims = { ...mockDims, width: 360, height: 640, fontScale: 1 };
  setOS('android');
  hasFavourite = false;
});
afterEach(async () => {
  await hide();
  jest.restoreAllMocks();
});

type Case = [name: string, open: () => Promise<unknown>, field: () => Promise<any>, main: () => any, covered?: number];
// The tab bar (49 high, plus the inset) is already below the screens inside the tabs.
const IN_TABS = KEYBOARD - 49;
const addTab = (url: string, tab?: string) => async () => {
  await open(() => url);
  if (tab) await fireEvent.press(await screen.findByRole('tab', { name: tab }));
};
const saveAsFavourite = async () => fireEvent(await screen.findByLabelText('Save as favourite'), 'valueChange', true);
const openPlanSearch = async () => {
  await open(() => '/plan');
  await fireEvent.press(screen.getByRole('button', { name: 'Search' }));
};
const cases: Case[] = [
  ['Add expense', addTab('/add'), field('Payee'), button('Save expense')],
  ['Add income', addTab('/add', 'Income'), field('Payee'), button('Save income')],
  [
    'Add with Save as favourite',
    async () => {
      hasFavourite = true;
      await addTab('/add')();
      await saveAsFavourite();
    },
    field('Name'),
    button('Save expense'),
  ],
  ['Transfer', addTab('/add', 'Transfer'), field('Name / note'), button('Save transfer')],
  ['Loan', addTab('/add', 'Loan'), field('Name / note'), button('Save loan')],
  [
    'Favourite',
    () => {
      hasFavourite = true;
      return open(() => `/favourite/${ids.favourite}`);
    },
    field('Name'),
    button('Save changes'),
  ],
  ['Schedule', () => open(() => `/schedule/${ids.schedule}`), field('Payee'), button('Save changes')],
  ['Category', () => open(() => `/category/${ids.category}`), field('Category name'), button('Save category')],
  ['Rates', () => open(() => '/settings/rates'), field('USD manual rate'), button('Save USD rate')],
  ['Search', () => open(() => '/search'), field('Search payee, memo, category, account or amount'), button('Export these results')],
  ['Register', () => open(() => `/accounts/${ids.account}`), field('Search transactions'), button('Reconcile'), IN_TABS],
  ['Plan', openPlanSearch, field('Search categories'), button('Add transaction'), IN_TABS],
  [
    'Sign in',
    () =>
      alone(() => (
        <SessionProvider client={fakeSupabase() as never} deviceDb={null}>
          <AuthForm title="Sign in" submitLabel="Sign in" onSubmit={async () => {}} switchText="New here?" switchHref="/sign-up" />
        </SessionProvider>
      )),
    async () => screen.findByPlaceholderText('Password'),
    button('Sign in'),
  ],
  ['Onboarding name', () => alone(() => <NameStep name="Home" onChange={noop} onBack={noop} onNext={noop} />), field('Budget name'), button('Continue')],
  [
    'Onboarding rate',
    () =>
      alone(() => (
        <RateStep draft={initialDraft()} update={noop} onBack={noop} onNext={noop} nextLabel="Finish" nextDisabled={false} error={null} />
      )),
    field('USD rate'),
    button('Finish'),
  ],
];

describe.each(cases)('%s', (_name, openScreen, findField, main, covered = KEYBOARD) => {
  test('the field and the main button stay above the keyboard, and all returns when it closes', async () => {
    await openScreen();
    const rest = below(await findField());
    const mainRest = below(main());
    const before = shown();
    await show();
    expect(below(await findField()) - rest).toBe(covered);
    expect(below(main()) - mainRest).toBeGreaterThanOrEqual(covered);
    await show(KEYBOARD + 40); // the suggestions row or the emoji panel
    expect(below(await findField()) - rest).toBe(covered + 40);
    await hide();
    expect(shown()).toBe(before);
  });

  test('no scroll view eats the first tap', async () => {
    await openScreen();
    await findField();
    await show();
    const taps: unknown[] = [];
    // The nearest screen only: Plan stays mounted under the others, and has a row of its own.
    const walk = (n: any) => {
      if (!n || typeof n === 'string') return;
      if (Array.isArray(n)) return n.forEach(walk);
      if (/ScrollView/.test(n.type)) taps.push(n.props.keyboardShouldPersistTaps);
      walk(n.children);
    };
    walk(screen.toJSON());
    expect(taps.length).toBeGreaterThan(0);
    expect(taps.every((v) => v === 'handled')).toBe(true);
  });
});

describe('the number keypad of the Add screen', () => {
  test.each([
    ['Expense', 'Payee'],
    ['Income', 'Name / note'],
    ['Transfer', 'Name / note'],
    ['Loan', 'Name / note'],
  ])('%s: gives way to the keyboard, and is back with its amount when that closes', async (tab, label) => {
    await addTab('/add', tab)();
    await fireEvent.press(within(await screen.findByTestId('keypad')).getByText('5'));
    await show();
    expect(screen.queryByTestId('keypad')).toBeNull();
    await fireEvent.changeText(screen.getByLabelText(label), 'Ali');
    await hide();
    await fireEvent.press(within(screen.getByTestId('keypad')).getByText('7'));
    expect(screen.getByTestId('amount')).toHaveTextContent('57');
    expect(screen.getByLabelText(label).props.value).toBe('Ali');
  });

  test('choosing what the keypad writes to closes the keyboard', async () => {
    await addTab('/add', 'Transfer')();
    const dismiss = jest.spyOn(Keyboard, 'dismiss').mockImplementation(noop);
    await fireEvent.press(await screen.findByRole('button', { name: /^Fee, / }));
    expect(dismiss).not.toHaveBeenCalled();
    await show();
    await fireEvent.press(screen.getByRole('button', { name: /^Fee, / }));
    expect(dismiss).toHaveBeenCalledTimes(1);
    await fireEvent.press(screen.getByRole('button', { name: 'Amount' }));
    expect(dismiss).toHaveBeenCalledTimes(2);
  });

  test('the tabs make room on a small screen only', async () => {
    await addTab('/add')();
    await show();
    expect(screen.queryByRole('tab', { name: 'Income' })).toBeNull();
    await hide();
    expect(screen.getByRole('tab', { name: 'Income' })).toBeTruthy();
    mockDims = { ...mockDims, width: 390, height: 844 };
    await show();
    expect(screen.getByRole('tab', { name: 'Income' })).toBeTruthy();
  });

  test('the tabs do not come and go while the keyboard changes its height', async () => {
    mockDims = { ...mockDims, height: 780 };
    await addTab('/add')();
    await screen.findByLabelText('Payee');
    await show(300); // 408 left
    expect(screen.getByRole('tab', { name: 'Income' })).toBeTruthy();
    await show(340); // 368
    expect(screen.getByRole('tab', { name: 'Income' })).toBeTruthy();
    await hide();
    await show(340);
    expect(screen.queryByRole('tab', { name: 'Income' })).toBeNull();
    await show(300);
    expect(screen.queryByRole('tab', { name: 'Income' })).toBeNull();
  });

  test('the favourites make room like the tabs, and are back with the keypad', async () => {
    hasFavourite = true;
    await addTab('/add')();
    const taxi = () => screen.queryByRole('button', { name: 'Taxi, 3,000' });
    await screen.findByLabelText('Payee');
    expect(taxi()).toBeTruthy();
    await show();
    expect(taxi()).toBeNull();
    await hide();
    expect(taxi()).toBeTruthy();
    mockDims = { ...mockDims, width: 390, height: 844 };
    await show();
    expect(taxi()).toBeTruthy();
  });

  test('tapping a favourite closes the keyboard: the keypad is back with its amount', async () => {
    hasFavourite = true;
    mockDims = { ...mockDims, width: 390, height: 844 };
    await addTab('/add')();
    await screen.findByLabelText('Payee');
    await show();
    await fireEvent.press(screen.getByRole('button', { name: 'Taxi, 3,000' }));
    expect(screen.getByTestId('keypad')).toBeTruthy();
    expect(screen.getByTestId('amount')).toHaveTextContent('3,000');
  });

  test('a floating keyboard covers nothing: the keypad stays', async () => {
    await addTab('/add')();
    await screen.findByLabelText('Payee');
    await show(-BOTTOM);
    expect(screen.getByTestId('keypad')).toBeTruthy();
  });
});

describe('the scroll position', () => {
  // A layout for the one shared set of native mocks: the form's content, and how much of it shows.
  const y = { amount: 0, name: 66, payee: 122, fee: 400 };
  const TYPING = 200;
  const RESTING = 115;
  let offset = 0;
  let view = RESTING;
  let measured: jest.Mock[] = [];
  let scrollTo: jest.Mock;
  const form = (name: string) => screen.getByLabelText(name);
  const scroller = () => {
    let n: any = form('Name / note').parent;
    while (!/ScrollView/.test(n.type)) n = n.parent;
    return n;
  };
  const scrolled = async (to: number) => {
    offset = to;
    await fireEvent(scroller(), 'scroll', { nativeEvent: { contentOffset: { y: to } } });
  };
  /** As the phone does it: the scroll view reports each position it was sent to. */
  const follow = async () => {
    for (const [{ y: to }] of scrollTo.mock.calls.splice(0)) await scrolled(to);
  };
  const settle = async () => {
    await follow();
    await act(async () => jest.advanceTimersByTime(1000));
    await follow();
  };
  const openKeyboard = async (label: string) => {
    await fireEvent(form(label), 'focus');
    view = TYPING;
    await show();
    await settle();
  };
  const closeIt = async () => {
    view = RESTING;
    await hide();
    await settle();
  };
  const drag = async (to: number) => {
    await fireEvent(scroller(), 'scrollBeginDrag');
    await scrolled(to);
  };

  beforeEach(async () => {
    const scroll = React.createRef<any>();
    const box = React.createRef<any>();
    await alone(() => (
      <ScrollView ref={scroll}>
        <View ref={box} />
      </ScrollView>
    ));
    const { getInnerViewRef, getNativeScrollRef } = scroll.current;
    const { measureLayout } = box.current;
    scrollTo = scroll.current.scrollTo;
    await screen.unmount();
    offset = 0;
    view = RESTING;
    getInnerViewRef.mockReturnValue({});
    getNativeScrollRef.mockReturnValue({ measure: (done: any) => done(0, 0, 360, view) });
    // Which block is measured shows in what it holds.
    measureLayout.mockImplementation(function (this: any, _to: unknown, done: any) {
      const label = this?.props?.accessibilityLabel ?? '';
      if (/^Fee/.test(label)) done(0, y.fee, 300, 44);
      else if (this?.props?.testID === 'amount-row') done(0, y.amount, 300, 66);
      else done(0, y.payee, 300, 98);
    });
    measured = [getInnerViewRef, getNativeScrollRef, measureLayout];
    scrollTo.mockClear();
  });
  afterEach(() => {
    measured.forEach((m) => m.mockReset());
  });
  const openAdd = async (tab?: string) => {
    await addTab('/add', tab)();
    await screen.findByLabelText('Name / note');
  };

  test('the payee scrolls only as far as its suggestions need, and the amount is back when the keyboard closes', async () => {
    await openAdd();
    await openKeyboard('Payee');
    expect(offset).toBe(y.payee + 98 - TYPING);
    await closeIt();
    expect(offset).toBe(0);
  });

  test('a payee that already fits does not scroll', async () => {
    await openAdd();
    await fireEvent(form('Payee'), 'focus');
    view = 300;
    await show();
    await settle();
    expect(offset).toBe(0);
  });

  test("Android's own scroll to a field is undone too", async () => {
    await openAdd('Transfer');
    await openKeyboard('Name / note');
    await scrolled(60);
    await closeIt();
    expect(offset).toBe(0);
  });

  test('a position chosen by hand stays while it shows the amount', async () => {
    await openAdd();
    await openKeyboard('Payee');
    await drag(0);
    await closeIt();
    expect(offset).toBe(0);
    y.amount = 20;
    await openKeyboard('Payee');
    await drag(15);
    await closeIt();
    expect(offset).toBe(15);
    y.amount = 0;
  });

  test('a position chosen by hand that hides the amount does not stay', async () => {
    await openAdd();
    await openKeyboard('Payee');
    await drag(90);
    await closeIt();
    expect(offset).toBe(0);
  });

  test('a form that was scrolled down before typing still shows the amount for the keypad', async () => {
    await openAdd();
    await drag(100);
    await openKeyboard('Payee');
    await closeIt();
    expect(offset).toBe(0);
  });

  test('the keypad on the fee: the fee is in view, not the amount', async () => {
    await openAdd('Transfer');
    await openKeyboard('Name / note');
    await fireEvent.press(screen.getByRole('button', { name: /^Fee, / }));
    await closeIt();
    expect(offset).toBe(y.fee + 44 - RESTING);
  });

  test('with favourites above it the amount is back after typing too', async () => {
    hasFavourite = true;
    y.amount = 48;
    try {
      await openAdd();
      await openKeyboard('Payee');
      expect(offset).toBeGreaterThan(0);
      await closeIt();
      expect(offset).toBe(0);
    } finally {
      y.amount = 0;
    }
  });

  test('turning on Save as favourite brings what it opens into view, without a keyboard', async () => {
    await openAdd();
    await saveAsFavourite();
    await settle();
    expect(offset).toBe(y.payee + 98 - RESTING); // the mock's height for any other block
  });

  test('Schedule edit does the same', async () => {
    await open(() => `/schedule/${ids.schedule}`);
    await screen.findByLabelText('Payee');
    await openKeyboard('Payee');
    expect(offset).toBeGreaterThan(0);
    await closeIt();
    expect(offset).toBe(0);
  });
});

describe('a screen and the sheets above it', () => {
  const lift = () => (StyleSheet.flatten(screen.getByTestId('space', { includeHiddenElements: true }).props.style) as any)?.paddingBottom ?? 0;
  const sheetLift = () => (StyleSheet.flatten(screen.getByTestId('sheet-root').props.style) as any).paddingBottom ?? 0;
  let setOpen: (open: boolean) => void = noop;
  function Page() {
    const [isOpen, set] = React.useState(false);
    setOpen = set;
    return (
      <KeyboardSpace testID="space">
        <Text>Page</Text>
        {isOpen ? (
          <Sheet visible onClose={noop}>
            <Text>Inside</Text>
          </Sheet>
        ) : null}
      </KeyboardSpace>
    );
  }
  const sheet = (open: boolean) => act(async () => setOpen(open));

  beforeEach(async () => {
    await alone(() => <Page />);
  });
  test('a field inside a sheet does not move the screen behind it', async () => {
    await sheet(true);
    await show();
    expect(sheetLift()).toBe(KEYBOARD);
    expect(lift()).toBe(0);
    // The sheet goes first, the keyboard a moment later: still nothing moves.
    await sheet(false);
    expect(lift()).toBe(0);
    await act(async () => jest.advanceTimersByTime(200));
    await hide();
    await act(async () => jest.advanceTimersByTime(2000));
    expect(lift()).toBe(0);
  });

  test('a screen already lifted waits for the keyboard, then stays down under the sheet', async () => {
    await show();
    expect(lift()).toBe(KEYBOARD);
    await sheet(true);
    expect(lift()).toBe(KEYBOARD);
    await hide();
    expect(lift()).toBe(0);
    await show();
    expect(lift()).toBe(0);
  });

  test('a keyboard that stays open after the sheet has gone belongs to the screen', async () => {
    await sheet(true);
    await show();
    await sheet(false);
    await act(async () => jest.advanceTimersByTime(2000));
    expect(lift()).toBe(KEYBOARD);
  });
});

describe('whose keyboard it is', () => {
  const planPadding = () => below(screen.getByRole('button', { name: 'Add transaction', includeHiddenElements: true }));
  const go = (fn: (router: any) => void) => act(async () => fn(require('expo-router').router));
  test('a screen under another one does not lift, nor when it comes back while the keyboard is closing', async () => {
    await open(() => '/plan');
    const rest = planPadding();
    await go((r) => r.push('/add'));
    await fireEvent(await screen.findByLabelText('Payee'), 'focus');
    await show();
    expect(planPadding()).toBe(rest);
    await go((r) => r.back());
    expect(planPadding()).toBe(rest);
    await hide();
    expect(planPadding()).toBe(rest);
  });

  test('a screen that opens while the keyboard stays open for its own field lifts in a moment', async () => {
    await open(() => '/plan');
    await show();
    await go((r) => r.push('/search'));
    const input = await screen.findByTestId('search-input');
    const rest = below(input);
    jest.spyOn(TextInput.State, 'currentlyFocusedInput').mockReturnValue({} as never);
    await act(async () => jest.advanceTimersByTime(700));
    expect(below(screen.getByTestId('search-input')) - rest).toBe(KEYBOARD);
  });

  test('a hide that never came: the keypad is back on return to the app, when no field is focused', async () => {
    const active: ((s: string) => void)[] = [];
    jest.spyOn(AppState, 'addEventListener').mockImplementation(((_: string, cb: (s: string) => void) => {
      active.push(cb);
      return { remove: noop };
    }) as never);
    await addTab('/add')();
    await screen.findByLabelText('Payee');
    await show();
    const focused = jest.spyOn(TextInput.State, 'currentlyFocusedInput').mockReturnValue({} as never);
    await act(async () => active.forEach((cb) => cb('active')));
    expect(screen.queryByTestId('keypad')).toBeNull(); // still typing
    focused.mockReturnValue(null as never);
    await act(async () => active.forEach((cb) => cb('active')));
    expect(screen.getByTestId('keypad')).toBeTruthy();
    // The next opening counts again.
    await show();
    expect(screen.queryByTestId('keypad')).toBeNull();
  });

  test('a hide that never came: tapping the amount brings the keypad back', async () => {
    await addTab('/add')();
    await screen.findByLabelText('Payee');
    expect(screen.queryByRole('button', { name: 'Amount' })).toBeNull();
    await show();
    await fireEvent.press(screen.getByRole('button', { name: 'Amount' }));
    expect(screen.getByTestId('keypad')).toBeTruthy();
  });

  test('Plan: tapping a category while searching closes the keyboard, and the sheet does not start lifted', async () => {
    await openPlanSearch();
    await show();
    const dismiss = jest.spyOn(Keyboard, 'dismiss').mockImplementation(noop);
    await fireEvent.press(screen.getByRole('button', { name: /^Groceries, / }));
    expect(dismiss).toHaveBeenCalledTimes(1);
    expect((StyleSheet.flatten(screen.getByTestId('sheet-root').props.style) as any).paddingBottom ?? 0).toBe(0);
  });
});

test('the wide layout has no tab bar to subtract', async () => {
  mockDims = { ...mockDims, width: 1280, height: 800 };
  await open(() => '/plan');
  const rest = below(button('Add transaction')());
  await show();
  expect(below(button('Add transaction')()) - rest).toBe(KEYBOARD);
});

test('the web is untouched', async () => {
  setOS('web');
  jest.spyOn(Keyboard, 'isVisible').mockReturnValue(false); // as react-native-web's stub
  await alone(() => <NameStep name="Home" onChange={noop} onBack={noop} onNext={noop} />);
  const before = shown();
  await show();
  expect(shown()).toBe(before);
});

describe('a saved payment on a small screen', () => {
  const openSaved = async () => {
    await open(() => `/add?id=${ids.payment}`);
    await screen.findByRole('button', { name: 'Save changes' });
  };
  const isIn = (node: any, ancestor: any) => {
    for (let p = node; p; p = p.parent) if (p === ancestor) return true;
    return false;
  };
  const scroller = () => {
    let node: any = screen.getByLabelText('Name / note');
    while (node && node.type !== 'RCTScrollView') node = node.parent;
    return node;
  };
  const keyHeight = () => (StyleSheet.flatten(within(screen.getByTestId('keypad')).getByRole('button', { name: '1' }).props.style) as any).height;

  test('the tabs, Flag and Approve scroll with the fields, so that there is room between the title and Save', async () => {
    mockDims = { ...mockDims, fontScale: 2 };
    await openSaved();
    for (const node of [screen.getByRole('tab', { name: 'Income' }), screen.getByRole('button', { name: 'Flag' }), screen.getByRole('button', { name: 'Receipt, Add a photo' })])
      expect(isIn(node, scroller())).toBe(true);
    expect(isIn(screen.getByRole('button', { name: 'Save changes' }), scroller())).toBe(false);
    expect(screen.getByRole('header', { name: 'Edit' })).toBeTruthy(); // the whole title would take two lines
    expect(keyHeight()).toBe(46);
    await fireEvent.press(screen.getByRole('tab', { name: 'Income' }));
    expect(screen.getByRole('tab', { name: 'Income' })).toBeSelected();
  });

  test('with room for them they stay above the fields', async () => {
    mockDims = { ...mockDims, width: 390, height: 844 };
    await openSaved();
    for (const node of [screen.getByRole('tab', { name: 'Income' }), screen.getByRole('button', { name: 'Flag' })]) expect(isIn(node, scroller())).toBe(false);
    expect(screen.getByRole('header', { name: 'Edit transaction' })).toBeTruthy();
    expect(keyHeight()).toBe(56);
  });
});

describe('onboarding while typing', () => {
  const nameStep = () => alone(() => <NameStep name="Home" onChange={noop} onBack={noop} onNext={noop} />);

  test('on a small screen the step makes room, and is back when the keyboard closes', async () => {
    await nameStep();
    expect(screen.getByText('Step 2 of 6')).toBeVisible();
    await show();
    expect(screen.getByText('Step 2 of 6', { includeHiddenElements: true })).not.toBeVisible();
    expect(screen.getByRole('header', { name: 'Name your budget' })).toBeVisible();
    await hide();
    expect(screen.getByText('Step 2 of 6')).toBeVisible();
  });

  test('with room for it the step stays', async () => {
    mockDims = { ...mockDims, height: 780 };
    await nameStep();
    await show();
    expect(screen.getByText('Step 2 of 6')).toBeVisible();
  });
});

describe('labels with large text', () => {
  test("the Add screen's tabs stay on one line", async () => {
    await addTab('/add')();
    for (const name of ['Expense', 'Income', 'Transfer', 'Loan'])
      expect(within(await screen.findByRole('tab', { name })).getByText(name).props).toMatchObject({ numberOfLines: 1, adjustsFontSizeToFit: true, maxFontSizeMultiplier: 1.2 });
  });

  test('so do the tabs at the bottom, in the colour of their state', async () => {
    mockDims = { ...mockDims, fontScale: 1.5 };
    await open(() => '/plan');
    for (const [name, color] of [['Plan', theme.color.accent], ['Accounts', theme.color.muted]]) {
      const label = screen.getByText(name);
      expect(label.props).toMatchObject({ numberOfLines: 1, adjustsFontSizeToFit: true, maxFontSizeMultiplier: 1.3 });
      expect(StyleSheet.flatten(label.props.style)).toMatchObject({ color, fontSize: 13 });
    }
  });
});
