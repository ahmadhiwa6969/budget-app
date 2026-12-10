import { DataGate } from '../../src/features/categories/DataGate';
import { RatesScreen } from '../../src/features/settings/RatesScreen';

export default function RatesRoute() {
  return (
    <DataGate>
      <RatesScreen />
    </DataGate>
  );
}
