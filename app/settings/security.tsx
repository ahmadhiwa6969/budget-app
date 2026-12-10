import { DataGate } from '../../src/features/categories/DataGate';
import { SecurityScreen } from '../../src/features/settings/SecurityScreen';

export default function SecurityRoute() {
  return (
    <DataGate>
      <SecurityScreen />
    </DataGate>
  );
}
