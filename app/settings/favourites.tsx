import { DataGate } from '../../src/features/categories/DataGate';
import { FavouritesScreen } from '../../src/features/favourites/FavouritesScreen';

export default function FavouritesRoute() {
  return (
    <DataGate>
      <FavouritesScreen />
    </DataGate>
  );
}
