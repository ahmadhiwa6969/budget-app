import type Feather from '@expo/vector-icons/Feather';
import type { ComponentProps } from 'react';

export type FeatherName = ComponentProps<typeof Feather>['name'];

/** The 24 stroke icons a category can wear; the key is stored in `category.icon`. */
export const CATEGORY_ICONS = [
  'home', 'zap', 'droplet', 'wifi', 'smartphone', 'shopping-cart',
  'coffee', 'truck', 'gift', 'heart', 'book', 'film',
  'music', 'briefcase', 'shield', 'tool', 'umbrella', 'globe',
  'users', 'scissors', 'activity', 'credit-card', 'star', 'map-pin',
] as const satisfies readonly FeatherName[];
