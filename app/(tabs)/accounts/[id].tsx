import { useLocalSearchParams } from 'expo-router';

import { RegisterScreen } from '../../../src/features/accounts/RegisterScreen';

export default function RegisterRoute() {
  const { id } = useLocalSearchParams<{ id: string }>();
  return <RegisterScreen id={id} />;
}
