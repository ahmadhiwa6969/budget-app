import * as fs from 'fs';
import * as path from 'path';
import { Appearance } from 'react-native';

const mockMap = new Map<string, string>();
const mockGet = jest.fn((k: string) => mockMap.get(k) ?? null);
jest.mock('expo-sqlite/kv-store', () => ({
  __esModule: true,
  default: {
    getItemSync: (k: string) => mockGet(k),
    setItemSync: (k: string, v: string) => mockMap.set(k, v),
  },
}));

import { activeScheme, applyAppearance, needsReload, resolveScheme, shouldReloadForSystem } from '../../src/ui/appearance';
import { readAppearanceChoice, writeAppearanceChoice } from '../../src/ui/appearanceStore';
import { darkPalette, lightPalette, theme } from '../../src/ui/theme';

beforeEach(() => {
  Object.assign(theme.color, lightPalette);
  mockMap.clear();
  mockGet.mockImplementation((k: string) => mockMap.get(k) ?? null);
});
afterEach(() => jest.restoreAllMocks());

const choices = ['system', 'light', 'dark'] as const;

describe('resolveScheme', () => {
  test.each(
    choices.flatMap((c) => (['light', 'dark', null] as const).map((s) => [c, s] as const)),
  )('choice %s, system %s', (choice, system) => {
    const expected = choice === 'system' ? (system ?? 'light') : choice;
    expect(resolveScheme(choice, system)).toBe(expected);
  });
});

describe('applyAppearance', () => {
  test.each(
    choices.flatMap((c) => (['light', 'dark'] as const).map((s) => [c, s] as const)),
  )('choice %s, system %s', (choice, system) => {
    jest.spyOn(Appearance, 'getColorScheme').mockReturnValue(system);
    mockMap.set('appearance', choice);
    const before = theme.color;
    const expected = choice === 'system' ? system : choice;
    expect(applyAppearance()).toBe(expected);
    expect(activeScheme()).toBe(expected);
    expect(theme.color).toEqual(expected === 'dark' ? darkPalette : lightPalette);
    expect(theme.color).toBe(before);
  });
});

describe('stored choice', () => {
  test('round-trips', () => {
    writeAppearanceChoice('dark');
    expect(readAppearanceChoice()).toBe('dark');
    expect(mockMap.get('appearance')).toBe('dark');
  });

  test.each(['Dark', ''])('garbage %j reads as system', (v) => {
    mockMap.set('appearance', v);
    jest.spyOn(Appearance, 'getColorScheme').mockReturnValue('light');
    expect(readAppearanceChoice()).toBe('system');
    expect(() => applyAppearance()).not.toThrow();
  });

  test('a throwing store reads as system', () => {
    mockGet.mockImplementation(() => {
      throw new Error('NativeDatabase is not a constructor');
    });
    jest.spyOn(Appearance, 'getColorScheme').mockReturnValue('light');
    expect(readAppearanceChoice()).toBe('system');
    expect(() => applyAppearance()).not.toThrow();
  });
});

describe('needsReload', () => {
  test.each([
    ['light', 'light', 'light', false],
    ['system', 'light', 'light', false],
    ['dark', 'light', 'light', true],
    ['system', 'dark', 'dark', false],
    ['light', 'dark', 'dark', true],
  ] as const)('next %s, active %s, system %s -> %s', (next, active, system, expected) => {
    expect(needsReload(next, active, system)).toBe(expected);
  });
});

describe('shouldReloadForSystem', () => {
  test.each([
    ['system', 'light', 'dark', true],
    ['system', 'dark', 'dark', false],
    ['light', 'light', 'dark', false],
    ['dark', 'dark', 'light', false],
    ['system', 'light', null, false],
  ] as const)('choice %s, active %s, system %s -> %s', (choice, active, system, expected) => {
    expect(shouldReloadForSystem(choice, active, system)).toBe(expected);
  });
});

test('index.js boots appearance before anything else', () => {
  const src = fs.readFileSync(path.join(__dirname, '../../index.js'), 'utf8');
  const imports = src.split('\n').filter((l) => l.startsWith('import '));
  expect(imports[0]).toBe("import './src/ui/bootAppearance';");
  expect(src.indexOf('bootAppearance')).toBeLessThan(src.indexOf('expo-router/entry'));
});
