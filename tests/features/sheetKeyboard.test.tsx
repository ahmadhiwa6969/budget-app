// The keyboard lies over a sheet's own window (edge-to-edge), so Sheet lifts itself above it.
import fs from 'fs';
import path from 'path';
import React from 'react';
import { DeviceEventEmitter, Keyboard, Platform, StyleSheet, Text } from 'react-native';
import { act, render, screen } from '@testing-library/react-native';

const TOP = 24;
const BOTTOM = 48;
const HEIGHT = 640;

jest.mock('react-native-safe-area-context', () => ({
  ...require('react-native-safe-area-context/jest/mock').default,
  useSafeAreaInsets: () => ({ top: 24, bottom: 48, left: 0, right: 0 }),
}));
jest.mock('react-native/Libraries/Utilities/useWindowDimensions', () => ({
  __esModule: true,
  default: () => ({ width: 360, height: 640, scale: 1, fontScale: 1 }),
}));

import type { Account, Category } from '../../src/domain/types';
import { AddAccountSheet } from '../../src/features/accounts/AddAccountSheet';
import { ReplacementPicker } from '../../src/features/categories/ReplacementPicker';
import { AccountPicker } from '../../src/features/transactions/AccountPicker';
import { CategoryPicker } from '../../src/features/transactions/CategoryPicker';
import { SplitEditor } from '../../src/features/transactions/SplitEditor';
import { Sheet, SheetsHidden } from '../../src/ui/components';

const show = (height: number) =>
  act(async () => {
    DeviceEventEmitter.emit('keyboardDidShow', { endCoordinates: { height, screenX: 0, screenY: HEIGHT - height, width: 360 } });
  });
const hide = () =>
  act(async () => {
    DeviceEventEmitter.emit('keyboardDidHide', { endCoordinates: { height: 0, screenX: 0, screenY: HEIGHT, width: 360 } });
  });

const style = (node: any) => (StyleSheet.flatten(node.props.style) ?? {}) as any;
const root = () => style(screen.getByTestId('sheet-root', { includeHiddenElements: true }));
const lift = () => root().paddingBottom ?? 0;
const scrollMax = () => style(screen.getByTestId('sheet-scroll')).maxHeight;
const sheet = (props: { visible?: boolean } = {}) => (
  <Sheet visible onClose={() => {}} {...props}>
    <Text>Inside</Text>
  </Sheet>
);

const setOS = (os: string) => jest.replaceProperty(Platform, 'OS', os as typeof Platform.OS);
beforeEach(() => setOS('android'));
afterEach(async () => {
  await hide();
  jest.restoreAllMocks();
});

test('the keyboard lifts the sheet by its height, and the sheet returns exactly when it closes', async () => {
  await render(sheet());
  const before = JSON.stringify(screen.toJSON());
  expect(lift()).toBe(0);
  await show(252);
  expect(lift()).toBe(252);
  await hide();
  expect(JSON.stringify(screen.toJSON())).toBe(before);
});

test('the scrim still covers the whole window while the sheet is lifted', async () => {
  await render(sheet());
  await show(252);
  expect(style(screen.getByLabelText('Close sheet'))).toMatchObject({ position: 'absolute', top: 0, bottom: 0, left: 0, right: 0 });
});

test('a sheet that appears with the keyboard already open starts lifted', async () => {
  await show(252);
  await render(sheet());
  expect(lift()).toBe(252);
});

test('the sheet follows a height change (suggestions, emoji panel)', async () => {
  await render(sheet());
  await show(252);
  await show(300);
  expect(lift()).toBe(300);
  await show(210);
  expect(lift()).toBe(210);
});

test('a floating keyboard covers nothing: Android then reports a height of minus the navigation bar', async () => {
  await render(sheet());
  await show(-BOTTOM);
  expect(lift()).toBe(0);
});

test('a sheet closed, or hidden by a cover, with the keyboard open comes back unlifted', async () => {
  await render(sheet());
  await show(252);
  await screen.rerender(sheet({ visible: false }));
  await hide();
  await screen.rerender(sheet());
  expect(lift()).toBe(0);

  await show(252);
  await screen.rerender(<SheetsHidden hidden>{sheet()}</SheetsHidden>);
  await hide();
  await screen.rerender(<SheetsHidden hidden={false}>{sheet()}</SheetsHidden>);
  expect(lift()).toBe(0);
});

test('an unmounted sheet stops listening', async () => {
  const removed: jest.Mock[] = [];
  const add = Keyboard.addListener.bind(Keyboard);
  jest.spyOn(Keyboard, 'addListener').mockImplementation((...args: Parameters<typeof add>) => {
    const sub = add(...args);
    const remove = jest.fn(() => sub.remove());
    // Only the sheet's own listeners: the ScrollViews inside have theirs.
    if (args[0].startsWith('keyboardDid')) removed.push(remove);
    return { ...sub, remove } as ReturnType<typeof add>;
  });
  await render(sheet());
  await show(252);
  expect(removed.length).toBeGreaterThanOrEqual(2);
  await screen.unmount();
  removed.forEach((r) => expect(r).toHaveBeenCalledTimes(1));
});

test('a lifted sheet is capped below the status bar and scrolls; at rest it is capped to the whole screen', async () => {
  await render(sheet());
  expect(scrollMax()).toBe(HEIGHT - TOP - 8 - 26 - 24 - BOTTOM);
  await show(252);
  const content = scrollMax();
  const { paddingBottom } = style(screen.getByTestId('sheet'));
  expect(content).toBeGreaterThan(200);
  // 26: the handle and its margins.
  expect(content + 26 + paddingBottom + 252).toBeLessThanOrEqual(HEIGHT - TOP);
});

test('on iOS the reported height includes the home indicator, which the sheet already pads', async () => {
  setOS('ios');
  await render(sheet());
  await show(300);
  expect(lift()).toBe(300 - BOTTOM);
});

test('on the web nothing lifts a sheet, but in a short window it scrolls', async () => {
  setOS('web');
  jest.spyOn(Keyboard, 'isVisible').mockReturnValue(false); // as react-native-web's stub
  await render(sheet());
  await show(252);
  expect(lift()).toBe(0);
  expect(style(screen.getByTestId('sheet-scroll')).maxHeight).toBeGreaterThan(0);
});

const groups = [{ id: 'g', name: 'Home', sort: 0, hidden: false, deleted: false }] as any[];
const categories = [
  { id: 'a', name: 'Rent', groupId: 'g', sort: 0, hidden: false, deleted: false, systemKey: null },
] as unknown as Category[];
const noop = () => {};
const splits = [
  { categoryId: null, text: '', note: null },
  { categoryId: null, text: '', note: null },
];

test('the category list shrinks so the search field and the list fit above the keyboard together', async () => {
  await render(<CategoryPicker categories={categories} groups={groups} onPick={noop} onClose={noop} />);
  const list = () => style(screen.getByTestId('category-list'));
  expect(list().maxHeight).toBeUndefined();
  await show(252);
  expect(list().maxHeight).toBe(scrollMax());
});

test.each([
  ['AddAccountSheet', () => <AddAccountSheet onCreate={async () => {}} onClose={noop} />],
  ['AccountPicker', () => <AccountPicker accounts={[] as Account[]} onPick={noop} onClose={noop} />],
  ['CategoryPicker', () => <CategoryPicker categories={categories} groups={groups} onPick={noop} onClose={noop} />],
  [
    'SplitEditor',
    () => <SplitEditor splits={splits} onChange={noop} total={0} currency="IQD" categories={categories} groups={groups} onClose={noop} />,
  ],
  [
    'ReplacementPicker',
    () => (
      <ReplacementPicker title="T" confirmLabel="OK" source={categories[0]} categories={categories} groups={groups} about={() => ''} onConfirm={() => new Promise(() => {})} onDone={noop} onClose={noop} />
    ),
  ],
])('%s: no scroll view eats the first tap while the keyboard is open', async (_name, ui) => {
  await render(ui());
  const found: any[] = [];
  const walk = (n: any) => {
    if (!n || typeof n === 'string') return;
    if (Array.isArray(n)) return n.forEach(walk);
    if (/ScrollView/.test(n.type)) found.push(n.props.keyboardShouldPersistTaps);
    walk(n.children);
  };
  walk(screen.toJSON());
  expect(found.length).toBeGreaterThan(0);
  expect(found.every((v) => v === 'handled')).toBe(true);
});

// On Android a scrollable parent takes the drag from an inner list, unless the list has nestedScrollEnabled.
// Read from the source, so that a list added to a sheet later is covered too.
test('every list with its own height inside a sheet can still be scrolled there', () => {
  const src = path.join(__dirname, '../../src/features');
  const files = (fs.readdirSync(src, { recursive: true }) as string[]).filter((f) => f.endsWith('.tsx'));
  const lists: string[] = [];
  const stuck: string[] = [];
  for (const f of files) {
    const code = fs.readFileSync(path.join(src, f), 'utf8');
    if (!code.includes('<Sheet')) continue;
    const capped = [...code.matchAll(/^ {2}(\w+): \{[^}]*maxHeight/gm)].map((m) => `styles.${m[1]}`);
    for (const [tag] of code.matchAll(/<ScrollView\b(?:=>|[^>])*>/g)) {
      if (!tag.includes('maxHeight') && !capped.some((c) => new RegExp(`style=\\{${c}\\}`).test(tag))) continue;
      lists.push(f);
      if (!tag.includes('nestedScrollEnabled')) stuck.push(f);
    }
  }
  expect(lists.length).toBeGreaterThanOrEqual(8);
  expect(stuck).toEqual([]);
});
