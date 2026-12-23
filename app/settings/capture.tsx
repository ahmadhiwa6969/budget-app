import { CaptureSettingsScreen } from '../../src/features/capture/CaptureSettingsScreen';
import { DataGate } from '../../src/features/categories/DataGate';

export default function CaptureSettingsRoute() {
  return (
    <DataGate>
      <CaptureSettingsScreen />
    </DataGate>
  );
}
