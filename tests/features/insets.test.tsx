// Edge-to-edge Android draws the app under the status bar (top) and the 3-button navigation bar (bottom).
import React from 'react';
import { StyleSheet, Text } from 'react-native';
import { renderRouter, screen, waitFor } from 'expo-router/testing-library';
import { render, screen as plain } from '@testing-library/react-native';
import { testDeviceDb } from '../support/sessionFakes';

const TOP = 31;
const BOTTOM = 48;
let mockDriver: any = null;

jest.mock('react-native-safe-area-context', () => {
  const lib = require('react-native-safe-area-context/jest/mock').default;
  const { createElement } = require('react');
  const metrics = { frame: { x: 0, y: 0, width: 360, height: 780 }, insets: { top: 31, bottom: 48, left: 0, right: 0 } };
  return {
    ...lib,
    initialWindowMetrics: metrics,
    useSafeAreaInsets: () => metrics.insets,
    SafeAreaProvider: ({ children }: any) => createElement(lib.SafeAreaProvider, { initialMetrics: metrics }, children),
  };
});
let mockDims = { width: 360, height: 780, scale: 1, fontScale: 1 };
jest.mock('react-native/Libraries/Utilities/useWindowDimensions', () => ({ __esModule: true, default: () => mockDims }));
jest.mock('../../src/platform/supabase', () => ({ supabase: null, isSupabaseConfigured: false }));
jest.mock('../../src/data/deviceDb', () => ({
  get deviceDbDriver() {
    return mockDriver;
  },
}));
jest.mock('../../src/platform/widgets', () => ({ widgetsAvailable: false, clearAll: jest.fn(async () => {}) }));
jest.mock('../../src/platform/fx', () => ({ fetchLiveRates: jest.fn(async () => ({})) }));
jest.mock('expo-local-authentication', () => ({
  SecurityLevel: { NONE: 0 },
  getEnrolledLevelAsync: jest.fn(async () => 0),
  authenticateAsync: jest.fn(async () => ({ success: true })),
}));

import { createServices } from '../../src/data/services';
import { createSqliteRepository } from '../../src/data/sqliteRepository';
import { StatusScreen } from '../../src/features/StatusScreen';
import { Sheet } from '../../src/ui/components';
import { theme } from '../../src/ui/theme';

const seed = async (db: any) => {
  const s = createServices(createSqliteRepository(db, 'b1'), () => 1000);
  await s.seedBudget('Home', ['Groceries']);
  await s.createAccount({ name: 'Cash', type: 'cash', currency: 'IQD', startingBalance: 0 });
};
const routes = () => ({
  _layout: require('../../app/_layout').default,
  index: require('../../app/index').default,
  add: require('../../app/add').default,
  search: require('../../app/search').default,
  '(tabs)/_layout': require('../../app/(tabs)/_layout').default,
  '(tabs)/plan': require('../../app/(tabs)/plan').default,
  '(tabs)/accounts/_layout': require('../../app/(tabs)/accounts/_layout').default,
  '(tabs)/accounts/index': require('../../app/(tabs)/accounts/index').default,
  '(tabs)/reports': require('../../app/(tabs)/reports').default,
  '(tabs)/more': require('../../app/(tabs)/more').default,
});

/** Space kept free at one edge by the views around `node` (only the inset-sized paddings). */
function reserved(node: any, edge: 'paddingTop' | 'paddingBottom', inset: number): number {
  let n = 0;
  for (let p = node.parent; p; p = p.parent)
    if (typeof p.type === 'string' && (StyleSheet.flatten(p.props.style) as any)?.[edge] === inset) n += inset;
  return n;
}

async function open(url: string) {
  mockDriver = testDeviceDb({ 'budget.id': 'b1' }, seed);
  await renderRouter(routes(), { initialUrl: url });
  await waitFor(() => expect(screen).toHavePathname(url));
}

beforeEach(() => {
  mockDims = { ...mockDims, width: 360, height: 780 };
});

test('the Add screen keeps clear of the status bar and the navigation bar', async () => {
  await open('/add');
  const form = await screen.findByTestId('quick-add');
  expect(reserved(form, 'paddingTop', TOP)).toBe(TOP);
  expect(reserved(form, 'paddingBottom', BOTTOM)).toBe(BOTTOM);
});

test('so does every other screen outside the tabs (search)', async () => {
  await open('/search');
  expect(reserved(await screen.findByLabelText('Search payee, memo, category, account or amount'), 'paddingBottom', BOTTOM)).toBe(BOTTOM);
});

test('covering the app never moves it into a view that was not there before', async () => {
  await open('/plan');
  let around: any = await screen.findByRole('button', { name: 'Add transaction' });
  while (around && around.props.importantForAccessibility === undefined) around = around.parent;
  expect(around.props).toMatchObject({ importantForAccessibility: 'auto', collapsable: false });
});

test('nor does saving move the form', async () => {
  await open('/add');
  let around: any = await screen.findByLabelText('Payee');
  while (around && around.props.pointerEvents === undefined) around = around.parent;
  expect(around.props).toMatchObject({ pointerEvents: 'auto', collapsable: false });
});

test('the tabs are not padded twice: the tab bar has the inset', async () => {
  await open('/plan');
  const add = await screen.findByRole('button', { name: 'Add transaction' });
  expect(reserved(add, 'paddingTop', TOP)).toBe(TOP);
  expect(reserved(add, 'paddingBottom', BOTTOM)).toBe(0);
  expect(reserved(screen.getByLabelText(/^Plan, tab/), 'paddingBottom', BOTTOM)).toBe(BOTTOM);
});

test('the wide layout has no bottom tab bar, so its screens are padded', async () => {
  mockDims = { ...mockDims, width: 1280, height: 800 };
  await open('/plan');
  expect(reserved(await screen.findByTestId('side-nav'), 'paddingBottom', BOTTOM)).toBe(BOTTOM);
});

test("a sheet's bottom padding includes the inset", async () => {
  await render(
    <Sheet visible onClose={() => {}}>
      <Text>Inside</Text>
    </Sheet>,
  );
  const sheet = plain.getByTestId('sheet');
  expect(StyleSheet.flatten(sheet.props.style)).toMatchObject({ paddingBottom: theme.space(6) + BOTTOM });
});

test('a full-screen cover fills the screen and keeps its content inside the insets', async () => {
  await render(<StatusScreen title="Budget is locked" />);
  const cover = plain.getByText('Budget is locked').parent!;
  expect(StyleSheet.flatten(cover.props.style)).toMatchObject({
    paddingTop: theme.space(6) + TOP,
    paddingBottom: theme.space(6) + BOTTOM,
  });
});
