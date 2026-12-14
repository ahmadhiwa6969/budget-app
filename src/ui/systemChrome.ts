import { useEffect } from 'react';
import { Platform } from 'react-native';
import * as SystemUI from 'expo-system-ui';
import { activeScheme, paintWebChrome } from './appearance';
import { theme } from './theme';

/**
 * Paints the window behind the app in the active palette. A phone theme change while Budget runs
 * (choice System) is not applied live and does not reload on return from background, which could
 * drop a half-typed transaction; it applies the next time Budget starts.
 */
export function useSystemChrome(): void {
  useEffect(() => {
    void SystemUI.setBackgroundColorAsync(theme.color.bg).catch(() => undefined);
    if (Platform.OS === 'web' && typeof document !== 'undefined') {
      paintWebChrome(activeScheme(), theme.color.bg, document);
    }
  }, []);
}
