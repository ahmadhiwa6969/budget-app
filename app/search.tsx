import { DataGate } from '../src/features/categories/DataGate';
import { SearchScreen } from '../src/features/search/SearchScreen';

export default function SearchRoute() {
  return (
    <DataGate>
      <SearchScreen />
    </DataGate>
  );
}
