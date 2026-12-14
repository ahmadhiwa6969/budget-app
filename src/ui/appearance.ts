import { Appearance, type ColorSchemeName, Platform } from 'react-native';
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

/**
 * Points the native theme (Android DayNight: navigation-bar icons, alerts, the Modal windows behind
 * sheets, Switch defaults, text handles) at the app's choice: follow the phone for System, force the
 * scheme otherwise. Once forced, `Appearance.getColorScheme()` reports the forced value, not the phone's.
 * No-op on web (react-native-web has no override). Never throws.
 */
export function applyNativeScheme(choice: AppearanceChoice, scheme: ColorScheme): void {
  if (Platform.OS === 'web' || typeof Appearance.setColorScheme !== 'function') return;
  try {
    Appearance.setColorScheme(choice === 'system' ? 'unspecified' : scheme);
  } catch {
    // Boot must never crash; native chrome then just follows the phone.
  }
}

/** Web: sets `color-scheme` (scrollbars, form controls) and the body background before the first paint. */
export function paintWebChrome(scheme: ColorScheme, bg: string, doc: Document): void {
  doc.documentElement.style.colorScheme = scheme;
  if (doc.body) doc.body.style.backgroundColor = bg;
}

/**
 * Resolves the stored choice and the phone's scheme, then writes that palette into `theme.color`.
 * The phone's scheme is read before the native override is set. Within one process a reload keeps the
 * override, so AppearanceScreen sets the new choice's override before it reloads; a cold start always
 * begins following the phone.
 */
export function applyAppearance(): ColorScheme {
  const choice = readAppearanceChoice();
  const scheme = resolveScheme(choice, Appearance.getColorScheme());
  Object.assign(theme.color, scheme === 'dark' ? darkPalette : lightPalette);
  active = scheme;
  applyNativeScheme(choice, scheme);
  if (Platform.OS === 'web' && typeof document !== 'undefined') {
    paintWebChrome(scheme, theme.color.bg, document);
  }
  return scheme;
}

/** The scheme last applied; `light` until `applyAppearance` has run. */
export function activeScheme(): ColorScheme {
  return active;
}

/**
 * Whether choosing `next` needs a reload. A forced choice reloads only if it differs from the palette
 * on screen. System always reloads: while Light or Dark is forced the native side reports the forced
 * scheme, so the phone's real scheme is only known after the override is lifted and the app restarts.
 */
export function needsReload(next: AppearanceChoice, active: ColorScheme): boolean {
  return next === 'system' || next !== active;
}
