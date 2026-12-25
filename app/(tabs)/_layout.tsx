import type { ErrorBoundaryProps } from 'expo-router';
import { Tabs } from 'expo-router/js-tabs';
import { type ColorValue, Text, useWindowDimensions } from 'react-native';

import { useDataStatus } from '../../src/features/data';
import { SideNav } from '../../src/features/shell/SideNav';
import { useWideLayout } from '../../src/features/shell/useWideLayout';
import { StatusScreen } from '../../src/features/StatusScreen';
import { theme } from '../../src/ui/theme';

/** Four words side by side: large text grows only as far as they fit. */
const LargeLabel = ({ color, children }: { color: ColorValue; children: string }) => (
  <Text numberOfLines={1} adjustsFontSizeToFit maxFontSizeMultiplier={1.3} style={[LABEL, { color }]}>
    {children}
  </Text>
);
const LABEL = { fontFamily: theme.font.semibold, fontSize: 13, textAlign: 'center' } as const;

export default function TabsLayout() {
  // Tab screens read the budget through the data hooks: wait until the repository is loaded.
  const data = useDataStatus();
  // ≥1024 px: a left side navigation instead of the bottom tab bar (the Plan route adds a register).
  const wide = useWideLayout();
  const isLarge = useWindowDimensions().fontScale > 1;
  if (data.error)
    return (
      <StatusScreen
        title="Couldn't load your budget."
        body={data.error}
        actions={[{ label: 'Retry', onPress: data.retry }]}
      />
    );
  if (!data.ready) return null;
  return (
    <Tabs
      tabBar={wide ? (props) => <SideNav {...props} /> : undefined}
      screenOptions={{
        headerShown: false,
        tabBarPosition: wide ? 'left' : 'bottom',
        sceneStyle: { backgroundColor: theme.color.bg },
        tabBarActiveTintColor: theme.color.accent,
        tabBarInactiveTintColor: theme.color.muted,
        tabBarStyle: {
          backgroundColor: theme.color.surface,
          borderTopColor: theme.color.line,
          borderTopWidth: 1,
          minHeight: 56,
        },
        tabBarLabelStyle: { fontFamily: theme.font.semibold, fontSize: 13 },
        ...(isLarge && { tabBarLabel: LargeLabel }),
        tabBarIconStyle: { display: 'none' },
        tabBarIcon: () => null,
      }}
    >
      <Tabs.Screen name="plan" options={{ title: 'Plan' }} />
      <Tabs.Screen name="accounts" options={{ title: 'Accounts' }} />
      <Tabs.Screen name="reports" options={{ title: 'Reports' }} />
      <Tabs.Screen name="more" options={{ title: 'More' }} />
    </Tabs>
  );
}

/** Render errors from tab screens (e.g. useBudget failing to load); retry remounts the screens. */
export function ErrorBoundary({ error, retry }: ErrorBoundaryProps) {
  return (
    <StatusScreen
      title="Couldn't load your budget."
      body={error.message}
      actions={[{ label: 'Retry', onPress: () => void retry() }]}
    />
  );
}
