// The keyboard lies over the app's edge-to-edge window, so every full screen with a field gives up that much room itself.
import React from 'react';
import { DeviceEventEmitter, Keyboard, Platform, ScrollView, StyleSheet, Text, View } from 'react-native';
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

const show = (height = KEYBOARD) =>
  act(async () => {
    DeviceEventEmitter.emit('keyboardDidShow', { endCoordinates: { height, screenX: 0, screenY: 640 - height, width: 360 } });
  });
const hide = () =>
  act(async () => {
    DeviceEventEmitter.emit('keyboardDidHide', { endCoordinates: { height: 0, screenX: 0, screenY: 640, width: 360 } });
  });

const ids: Record<'account' | 'category' | 'schedule', string> = { account: '', category: '', schedule: '' };
const seed = async (db: any) => {
  const repo = createSqliteRepository(db, 'b1');
  const s = createServices(repo, () => 1000);
  await s.seedBudget('Home', ['Groceries']);
  const cash = await s.createAccount({ name: 'Cash', type: 'cash', currency: 'IQD', startingBalance: 500_000 });
  await s.createAccount({ name: 'Bank', type: 'card', currency: 'IQD', startingBalance: 0 });
  ids.account = cash.id;
  ids.category = (await repo.list<Category>('categories')).find((c) => c.name === 'Groceries')!.id;
  await s.saveShortcut({ name: 'Top up', fromAccountId: cash.id, toAccountId: cash.id, amount: 1000, fee: null });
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
  mockDims = { ...mockDims, width: 360, height: 640 };
  setOS('android');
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
const openPlanSearch = async () => {
  await open(() => '/plan');
  await fireEvent.press(screen.getByRole('button', { name: 'Search' }));
};
const cases: Case[] = [
  ['Add expense', addTab('/add'), field('Payee'), button('Save expense')],
  ['Add income', addTab('/add', 'Income'), field('Payee'), button('Save income')],
  ['Transfer', addTab('/add', 'Transfer'), field('Name / note'), button('Save transfer')],
  ['Loan', addTab('/add', 'Loan'), field('Name / note'), button('Save loan')],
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

  test('a floating keyboard covers nothing: the keypad stays', async () => {
    await addTab('/add')();
    await screen.findByLabelText('Payee');
    await show(-BOTTOM);
    expect(screen.getByTestId('keypad')).toBeTruthy();
  });
});

test('the payee is scrolled to the top, so that its suggestions show; other fields are left to Android', async () => {
  // The native methods are one shared set of mocks for all refs.
  const scroller = React.createRef<any>();
  const view = React.createRef<any>();
  await alone(() => (
    <ScrollView ref={scroller}>
      <View ref={view} />
    </ScrollView>
  ));
  const { scrollTo, getInnerViewRef } = scroller.current;
  const { measureLayout } = view.current;
  await screen.unmount();
  getInnerViewRef.mockReturnValue({});
  measureLayout.mockImplementation((_to: unknown, done: (x: number, y: number) => void) => done(0, 116));
  scrollTo.mockClear();

  await addTab('/add')();
  await fireEvent(await screen.findByLabelText('Name / note'), 'focus');
  await show();
  expect(scrollTo).not.toHaveBeenCalled();
  await fireEvent(screen.getByLabelText('Payee'), 'focus');
  expect(scrollTo.mock.calls).toEqual([[{ y: 116, animated: true }]]);
  measureLayout.mockReset();
  getInnerViewRef.mockReset();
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
    jest.useFakeTimers();
  });
  afterEach(() => {
    jest.useRealTimers();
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
