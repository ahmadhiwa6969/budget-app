import { Tabs } from 'expo-router/js-tabs';

import { useDataReady } from '../../src/features/data';
import { theme } from '../../src/ui/theme';

export default function TabsLayout() {
  // Tab screens read the budget through the data hooks: wait until the repository is loaded.
  if (!useDataReady()) return null;
  return (
    <Tabs
      screenOptions={{
        headerShown: false,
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
        tabBarIconStyle: { display: 'none' },
        tabBarIcon: () => null,
      }}
    >
      <Tabs.Screen name="plan" options={{ title: 'Plan' }} />
      <Tabs.Screen name="accounts/index" options={{ title: 'Accounts' }} />
      <Tabs.Screen name="more" options={{ title: 'More' }} />
    </Tabs>
  );
}
