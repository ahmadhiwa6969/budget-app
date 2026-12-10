import { DataGate } from '../../src/features/categories/DataGate';
import { ExportScreen } from '../../src/features/settings/ExportScreen';

export default function ExportRoute() {
  return (
    <DataGate>
      <ExportScreen />
    </DataGate>
  );
}
