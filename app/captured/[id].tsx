import { useLocalSearchParams } from 'expo-router';
import { CaptureItemScreen } from '../../src/features/capture/CaptureItemScreen';
import { DataGate } from '../../src/features/categories/DataGate';

/** Same as the tabs: render errors get a retry screen. */
export { ErrorBoundary } from '../(tabs)/_layout';

/** One message to check. `id` is the id of the captured message, not of a transaction. */
export default function CaptureItemRoute() {
  const { id } = useLocalSearchParams<{ id: string }>();
  return (
    <DataGate>
      <CaptureItemScreen key={id} id={id} />
    </DataGate>
  );
}
