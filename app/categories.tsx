import { CategoryListScreen } from '../src/features/categories/CategoryListScreen';
import { DataGate } from '../src/features/categories/DataGate';

export default function CategoriesRoute() {
  return (
    <DataGate>
      <CategoryListScreen />
    </DataGate>
  );
}
