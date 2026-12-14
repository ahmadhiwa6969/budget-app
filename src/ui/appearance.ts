import { Appearance, type ColorSchemeName } from 'react-native';
import { readAppearanceChoice, type AppearanceChoice } from './appearanceStore';
import { darkPalette, lightPalette, theme } from './theme';

export type ColorScheme = 'light' | 'dark';

let active: ColorScheme = 'light';

export function resolveScheme(
  choice: AppearanceChoice,
  system: ColorSchemeName | null | undefined,
): ColorScheme {
  if (choice === 'light' || choice === 'dark') return choice;
  return system === 'dark' ? 'dark' : 'light';
}

/** Resolves the stored choice and the phone's scheme, then writes that palette into `theme.color`. */
export function applyAppearance(): ColorScheme {
  const scheme = resolveScheme(readAppearanceChoice(), Appearance.getColorScheme());
  Object.assign(theme.color, scheme === 'dark' ? darkPalette : lightPalette);
  active = scheme;
  return scheme;
}

/** The scheme last applied; `light` until `applyAppearance` has run. */
export function activeScheme(): ColorScheme {
  return active;
}

/** Whether choosing `next` now needs a reload: the palette it resolves to differs from the one on screen. */
export function needsReload(
  next: AppearanceChoice,
  active: ColorScheme,
  system: ColorSchemeName | null | undefined,
): boolean {
  return resolveScheme(next, system) !== active;
}

/** Whether the phone's scheme moved under a `system` choice, so the shown palette is stale. */
export function shouldReloadForSystem(
  choice: AppearanceChoice,
  active: ColorScheme,
  system: ColorSchemeName | null | undefined,
): boolean {
  return choice === 'system' && resolveScheme('system', system) !== active;
}
