import { useLocalSearchParams } from 'expo-router';

import { AccountsScreen } from '../../../src/features/accounts/AccountsScreen';

export default function AccountsRoute() {
  const { filter } = useLocalSearchParams<{ filter?: string }>();
  return <AccountsScreen filter={filter} />;
}
