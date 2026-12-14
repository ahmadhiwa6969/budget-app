import { useEffect, useRef } from 'react';
import { Appearance, AppState, type AppStateStatus, Platform } from 'react-native';
import * as SystemUI from 'expo-system-ui';
import { reloadApp } from '../platform/reload';
import { activeScheme, shouldReloadForSystem } from './appearance';
import { readAppearanceChoice } from './appearanceStore';
import { theme } from './theme';

/**
 * Paints the window behind the app in the active palette and, when the app returns to the
 * foreground after the phone's scheme changed under a `system` choice, reloads to repaint.
 * A system change while the app is visible does nothing; it applies at the next launch.
 */
export function useSystemChrome(): void {
  useEffect(() => {
    void SystemUI.setBackgroundColorAsync(theme.color.bg).catch(() => undefined);
    if (Platform.OS === 'web' && typeof document !== 'undefined') {
      document.documentElement.style.colorScheme = activeScheme();
    }
  }, []);

  const previous = useRef(AppState.currentState as AppStateStatus);
  useEffect(() => {
    const sub = AppState.addEventListener('change', (next) => {
      const was = previous.current;
      previous.current = next;
      if (next !== 'active' || was === 'active') return;
      if (shouldReloadForSystem(readAppearanceChoice(), activeScheme(), Appearance.getColorScheme())) {
        void reloadApp().catch(() => undefined);
      }
    });
    return () => sub.remove();
  }, []);
}
