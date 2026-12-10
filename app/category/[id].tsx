import { useLocalSearchParams } from 'expo-router';
import { CategoryEditScreen } from '../../src/features/categories/CategoryEditScreen';
import { DataGate } from '../../src/features/categories/DataGate';

export default function CategoryRoute() {
  const { id, groupId } = useLocalSearchParams<{ id: string; groupId?: string }>();
  return (
    <DataGate>
      <CategoryEditScreen id={id} groupId={groupId} />
    </DataGate>
  );
}
