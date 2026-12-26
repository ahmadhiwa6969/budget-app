import { useLocalSearchParams } from 'expo-router';

import { AccountsScreen } from '../../../src/features/accounts/AccountsScreen';

export default function AccountsRoute() {
  const { filter, month } = useLocalSearchParams<{ filter?: string; month?: string }>();
  return <AccountsScreen filter={filter} month={month} />;
}
