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

import { activeScheme, applyAppearance, applyNativeScheme, needsReload, paintWebChrome, resolveScheme } from '../../src/ui/appearance';
import { switchColors } from '../../src/ui/switchColors';
import { readAppearanceChoice, writeAppearanceChoice } from '../../src/ui/appearanceStore';
import { darkPalette, lightPalette, theme } from '../../src/ui/theme';

let setScheme: jest.SpyInstance;
beforeEach(() => {
  Object.assign(theme.color, lightPalette);
  setScheme = jest.spyOn(Appearance, 'setColorScheme').mockImplementation(() => undefined);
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

  test.each([
    ['system', 'light', 'unspecified'],
    ['system', 'dark', 'unspecified'],
    ['light', 'dark', 'light'],
    ['dark', 'light', 'dark'],
  ] as const)('choice %s on a %s phone points the native theme at %s', (choice, system, expected) => {
    jest.spyOn(Appearance, 'getColorScheme').mockReturnValue(system);
    mockMap.set('appearance', choice);
    applyAppearance();
    expect(setScheme).toHaveBeenCalledTimes(1);
    expect(setScheme).toHaveBeenCalledWith(expected);
  });

  test('reads the phone scheme before overriding it', () => {
    const order: string[] = [];
    jest.spyOn(Appearance, 'getColorScheme').mockImplementation(() => {
      order.push('get');
      return 'light';
    });
    setScheme.mockImplementation(() => void order.push('set'));
    mockMap.set('appearance', 'dark');
    applyAppearance();
    expect(order).toEqual(['get', 'set']);
  });
});

describe('applyNativeScheme', () => {
  test.each([
    ['system', 'light', 'unspecified'],
    ['light', 'light', 'light'],
    ['dark', 'dark', 'dark'],
  ] as const)('choice %s (palette %s) -> %s', (choice, scheme, expected) => {
    applyNativeScheme(choice, scheme);
    expect(setScheme).toHaveBeenCalledWith(expected);
  });

  test('a throwing native module is ignored', () => {
    setScheme.mockImplementation(() => {
      throw new Error('no native module');
    });
    expect(() => applyNativeScheme('dark', 'dark')).not.toThrow();
  });
});

describe('paintWebChrome', () => {
  test('sets color-scheme and the body background at once', () => {
    const doc = { documentElement: { style: {} as Record<string, string> }, body: { style: {} as Record<string, string> } };
    paintWebChrome('dark', '#111214', doc as unknown as Document);
    expect(doc.documentElement.style.colorScheme).toBe('dark');
    expect(doc.body.style.backgroundColor).toBe('#111214');
  });

  test('copes with no body yet', () => {
    const doc = { documentElement: { style: {} as Record<string, string> }, body: null };
    expect(() => paintWebChrome('light', '#F6F5F1', doc as unknown as Document)).not.toThrow();
    expect(doc.documentElement.style.colorScheme).toBe('light');
  });
});

describe('switchColors', () => {
  test('light keeps what each Switch set before', () => {
    applyAppearanceAs('light');
    expect(switchColors()).toEqual({ thumbColor: undefined, trackColor: { true: undefined, false: undefined } });
    expect(switchColors({ trackOn: true })).toEqual({
      thumbColor: undefined,
      trackColor: { true: lightPalette.accent, false: undefined },
    });
    expect(switchColors({ thumb: true, trackOn: true, trackOff: true })).toEqual({
      thumbColor: '#FFFFFF',
      trackColor: { true: lightPalette.accent, false: '#ECEAE4' },
    });
  });

  test('dark always uses the readable thumb and track tokens', () => {
    applyAppearanceAs('dark');
    const expected = { thumbColor: '#C7CBD1', trackColor: { true: darkPalette.accent, false: '#4A4F57' } };
    expect(switchColors()).toEqual(expected);
    expect(switchColors({ thumb: true, trackOn: true, trackOff: true })).toEqual(expected);
  });
});

function applyAppearanceAs(choice: 'light' | 'dark') {
  mockMap.set('appearance', choice);
  jest.spyOn(Appearance, 'getColorScheme').mockReturnValue('light');
  applyAppearance();
}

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
  // The phone's own scheme can't be read once the native theme is forced, so a move to System always reloads.
  test.each([
    ['light', 'light', false],
    ['dark', 'dark', false],
    ['dark', 'light', true],
    ['light', 'dark', true],
    ['system', 'light', true],
    ['system', 'dark', true],
  ] as const)('next %s, active %s -> %s', (next, active, expected) => {
    expect(needsReload(next, active)).toBe(expected);
  });
});

test('index.js boots appearance before anything else', () => {
  const src = fs.readFileSync(path.join(__dirname, '../../index.js'), 'utf8');
  const imports = src.split('\n').filter((l) => l.startsWith('import '));
  expect(imports[0]).toBe("import './src/ui/bootAppearance';");
  expect(src.indexOf('bootAppearance')).toBeLessThan(src.indexOf('expo-router/entry'));
});
