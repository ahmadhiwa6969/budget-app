import { useMemo } from 'react';
import { type Favourite, parseFavourites } from '../../domain/favourites';
import type { BudgetSetting } from '../../domain/types';
import { useRows } from '../shared/useRows';

/**
 * The favourites of both modes, in display order; null until loaded. Live-updating. `emptyOnError`: none, instead of null
 * for good, when they can't be read (for a screen that works without them).
 */
export function useFavourites(options?: { emptyOnError?: boolean }): Favourite[] | null {
  const settings = useRows<BudgetSetting>('budget_settings', options);
  return useMemo(() => settings && parseFavourites(settings), [settings]);
}
