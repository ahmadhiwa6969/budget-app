import { CapturedScreen } from '../../src/features/capture/CapturedScreen';
import { DataGate } from '../../src/features/categories/DataGate';

/** Same as the tabs: render errors get a retry screen. */
export { ErrorBoundary } from '../(tabs)/_layout';

/** The payments and messages from the owner's payment apps that wait for a look. */
export default function CapturedRoute() {
  return (
    <DataGate>
      <CapturedScreen />
    </DataGate>
  );
}
