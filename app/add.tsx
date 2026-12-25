import { useLocalSearchParams } from 'expo-router';
import { DataGate } from '../src/features/categories/DataGate';
import type { BillFreq } from '../src/domain/bills';
import { LOAN_KINDS } from '../src/features/transactions/loan';
import type { AddMode } from '../src/features/transactions/parts';
import { QuickAdd } from '../src/features/transactions/QuickAdd';

/** Same as the tabs: render errors (e.g. useBudget failing to load) get a retry screen. */
export { ErrorBoundary } from './(tabs)/_layout';

const MODES: AddMode[] = ['expense', 'income', 'transfer', 'loan'];
const REPEATS: BillFreq[] = ['week', 'month', 'year'];

/**
 * Quick add (modal). Deep-linkable: budgetapp://add?mode=transfer&accountId=…, or mode=loan with the choice
 * in `loan` (lent, repaid, borrowed, paidBack). `id` opens edit mode, with Repeat preset by `repeat`; `draft` goes on with the
 * unfinished payment.
 */
export default function AddRoute() {
  const { mode, loan, accountId, id, repeat, draft } = useLocalSearchParams<{
    mode?: string;
    loan?: string;
    accountId?: string;
    id?: string;
    repeat?: string;
    draft?: string;
  }>();
  return (
    <DataGate>
      <QuickAdd
        mode={MODES.find((m) => m === mode)}
        loan={LOAN_KINDS.find((k) => k.kind === loan)?.kind}
        accountId={accountId}
        id={id}
        repeat={REPEATS.find((r) => r === repeat)}
        isResumed={draft === '1'}
      />
    </DataGate>
  );
}
