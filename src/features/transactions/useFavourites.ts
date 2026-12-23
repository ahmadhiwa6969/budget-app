import { useMemo } from 'react';
import { type Favourite, parseFavourites } from '../../domain/favourites';
import type { BudgetSetting } from '../../domain/types';
import { useRows } from '../shared/useRows';

/** The favourites of both modes, in display order; null until loaded. Live-updating. */
export function useFavourites(): Favourite[] | null {
  const settings = useRows<BudgetSetting>('budget_settings');
  return useMemo(() => settings && parseFavourites(settings), [settings]);
}
