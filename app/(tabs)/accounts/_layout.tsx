import { Stack } from 'expo-router';

import { theme } from '../../../src/ui/theme';

/** Accounts tab: the list, with each account's register pushed on top (so it is not a tab button). */
export default function AccountsLayout() {
  return <Stack screenOptions={{ headerShown: false, contentStyle: { backgroundColor: theme.color.bg } }} />;
}
