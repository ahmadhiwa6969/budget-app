import React from 'react';
import { act, fireEvent, render, screen } from '@testing-library/react-native';
import { Appearance } from 'react-native';

const mockMap = new Map<string, string>();
const mockSet = jest.fn((k: string, v: string) => void mockMap.set(k, v));
jest.mock('expo-sqlite/kv-store', () => ({
  __esModule: true,
  default: {
    getItemSync: (k: string) => mockMap.get(k) ?? null,
    setItemSync: (k: string, v: string) => mockSet(k, v),
  },
}));

jest.mock('../../src/platform/reload', () => ({ reloadApp: jest.fn(async () => undefined) }));
jest.mock('react-native-safe-area-context', () => ({ useSafeAreaInsets: () => ({ top: 0, bottom: 0, left: 0, right: 0 }) }));

const mockPush = jest.fn();
let mockFocus: (() => void) | null = null;
jest.mock('expo-router', () => {
  const R = jest.requireActual('react');
  return {
    ...jest.requireActual('expo-router'),
    useRouter: () => ({ push: mockPush, back: jest.fn(), navigate: jest.fn(), replace: jest.fn() }),
    useFocusEffect: (cb: () => void) => {
      mockFocus = cb;
      R.useEffect(() => cb(), [cb]);
    },
  };
});

import { SessionProvider } from '../../src/features/session';
import { DataProvider } from '../../src/features/data';
import { AppearanceScreen } from '../../src/features/settings/AppearanceScreen';
import { MoreScreen } from '../../src/features/settings/MoreScreen';
import { reloadApp } from '../../src/platform/reload';
import { applyAppearance } from '../../src/ui/appearance';
import { lightPalette, theme } from '../../src/ui/theme';
import { testDeviceDb } from '../support/sessionFakes';

const reload = reloadApp as jest.Mock;
let setScheme: jest.SpyInstance;

beforeEach(() => {
  setScheme = jest.spyOn(Appearance, 'setColorScheme').mockImplementation(() => undefined);
  jest.clearAllMocks();
  mockMap.clear();
  Object.assign(theme.color, lightPalette);
  jest.spyOn(Appearance, 'getColorScheme').mockReturnValue('light');
  applyAppearance();
});
afterEach(() => jest.restoreAllMocks());

const radio = (name: string) => screen.getByRole('radio', { name });

describe('appearance screen', () => {
  test('shows the stored choice checked', async () => {
    mockMap.set('appearance', 'dark');
    jest.spyOn(Appearance, 'getColorScheme').mockReturnValue('dark');
    applyAppearance();
    await render(<AppearanceScreen />);
    expect(radio('Dark').props.accessibilityState.checked).toBe(true);
    expect(radio('System').props.accessibilityState.checked).toBe(false);
    expect(radio('Light').props.accessibilityState.checked).toBe(false);
  });

  test('choosing Dark stores it and reloads', async () => {
    await render(<AppearanceScreen />);
    await fireEvent.press(radio('Dark'));
    expect(mockMap.get('appearance')).toBe('dark');
    expect(reload).toHaveBeenCalledTimes(1);
  });

  test('choosing Light while showing light stores without reloading', async () => {
    mockMap.set('appearance', 'system');
    await render(<AppearanceScreen />);
    await fireEvent.press(radio('Light'));
    expect(mockMap.get('appearance')).toBe('light');
    expect(reload).not.toHaveBeenCalled();
  });

  test('choosing Light without a reload forces the native theme light at once', async () => {
    await render(<AppearanceScreen />);
    setScheme.mockClear();
    await fireEvent.press(radio('Light'));
    expect(setScheme).toHaveBeenCalledWith('light');
    expect(reload).not.toHaveBeenCalled();
  });

  test('forced Dark back to System on a light phone reloads, though the native side still reports dark', async () => {
    mockMap.set('appearance', 'dark');
    // Once forced, getColorScheme returns the forced value, not the phone's.
    jest.spyOn(Appearance, 'getColorScheme').mockReturnValue('dark');
    applyAppearance();
    await render(<AppearanceScreen />);
    setScheme.mockClear();
    await fireEvent.press(radio('System'));
    expect(mockMap.get('appearance')).toBe('system');
    expect(setScheme).toHaveBeenCalledWith('unspecified');
    expect(reload).toHaveBeenCalledTimes(1);
    // The native theme follows the phone again before the reload re-reads it.
    expect(setScheme.mock.invocationCallOrder[0]).toBeLessThan(reload.mock.invocationCallOrder[0]);
  });

  test('says a phone theme change applies at the next start', async () => {
    await render(<AppearanceScreen />);
    expect(screen.getByText(/next time Budget starts/)).toBeTruthy();
  });

  test('choosing the current option does nothing', async () => {
    await render(<AppearanceScreen />);
    await fireEvent.press(radio('System'));
    expect(mockSet).not.toHaveBeenCalled();
    expect(reload).not.toHaveBeenCalled();
  });

  test('reload failure asks for a restart', async () => {
    reload.mockRejectedValueOnce(new Error('no reload'));
    await render(<AppearanceScreen />);
    await fireEvent.press(radio('Dark'));
    expect(await screen.findByText('Restart Budget to apply')).toBeTruthy();
    expect(mockMap.get('appearance')).toBe('dark');
  });
});

test('More links to Appearance with the current choice', async () => {
  await render(
    <SessionProvider client={null} deviceDb={testDeviceDb({ 'budget.id': 'b1' })}>
      <DataProvider>
        <MoreScreen />
      </DataProvider>
    </SessionProvider>,
  );
  const row = await screen.findByRole('button', { name: /^Appearance/ });
  expect(screen.getAllByText('System').length).toBeGreaterThan(0);
  await act(async () => {
    await fireEvent.press(row);
  });
  expect(mockPush).toHaveBeenCalledWith('/settings/appearance');
});

test('More re-reads the Appearance subtitle when it regains focus', async () => {
  await render(
    <SessionProvider client={null} deviceDb={testDeviceDb({ 'budget.id': 'b1' })}>
      <DataProvider>
        <MoreScreen />
      </DataProvider>
    </SessionProvider>,
  );
  await screen.findByRole('button', { name: /^Appearance/ });
  expect(screen.queryByText('Light')).toBeNull();
  mockMap.set('appearance', 'light'); // chosen on the Appearance screen, no reload
  await act(async () => mockFocus?.());
  expect(screen.getByText('Light')).toBeTruthy();
});
