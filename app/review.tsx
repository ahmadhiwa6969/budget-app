import { useLocalSearchParams } from 'expo-router';
import { today } from '../src/data/serviceUtils';
import { DataGate } from '../src/features/categories/DataGate';
import { ReviewScreen } from '../src/features/review/ReviewScreen';

/** Same as the tabs: render errors get a retry screen. */
export { ErrorBoundary } from './(tabs)/_layout';

const MONTH = /^\d{4}-(0[1-9]|1[0-2])$/;

/** "Your month". Deep-linkable: budgetapp://review?month=2026-11; without a valid month, or with a future one, it shows last month. */
export default function ReviewRoute() {
  const { month } = useLocalSearchParams<{ month?: string }>();
  const valid = month !== undefined && MONTH.test(month) && month <= today().slice(0, 7) ? month : undefined;
  return (
    <DataGate>
      <ReviewScreen key={valid} month={valid} />
    </DataGate>
  );
}
