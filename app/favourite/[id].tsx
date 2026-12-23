import { useLocalSearchParams } from 'expo-router';
import { DataGate } from '../../src/features/categories/DataGate';
import { FavouriteEditScreen } from '../../src/features/favourites/FavouriteEditScreen';

/** One favourite, from the Favourites screen. */
export default function FavouriteRoute() {
  const { id } = useLocalSearchParams<{ id: string }>();
  return (
    <DataGate>
      <FavouriteEditScreen id={id} />
    </DataGate>
  );
}
