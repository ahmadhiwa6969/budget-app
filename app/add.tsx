import { useLocalSearchParams } from 'expo-router';
import { DataGate } from '../src/features/categories/DataGate';
import type { BillFreq } from '../src/domain/bills';
import type { Mode } from '../src/features/transactions/parts';
import { QuickAdd } from '../src/features/transactions/QuickAdd';

/** Same as the tabs: render errors (e.g. useBudget failing to load) get a retry screen. */
export { ErrorBoundary } from './(tabs)/_layout';

const MODES: Mode[] = ['expense', 'income', 'transfer'];
const REPEATS: BillFreq[] = ['week', 'month', 'year'];

/** Quick add (modal). Deep-linkable: budgetapp://add?mode=transfer&accountId=…; `id` opens edit mode, with Repeat preset by `repeat`. */
export default function AddRoute() {
  const { mode, accountId, id, repeat } = useLocalSearchParams<{
    mode?: string;
    accountId?: string;
    id?: string;
    repeat?: string;
  }>();
  return (
    <DataGate>
      <QuickAdd
        mode={MODES.find((m) => m === mode)}
        accountId={accountId}
        id={id}
        repeat={REPEATS.find((r) => r === repeat)}
      />
    </DataGate>
  );
}
