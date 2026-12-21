import { DataGate } from '../../src/features/categories/DataGate';
import { ImportScreen } from '../../src/features/import/ImportScreen';

export default function ImportRoute() {
  return (
    <DataGate>
      <ImportScreen />
    </DataGate>
  );
}
