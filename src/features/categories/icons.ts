import type Feather from '@expo/vector-icons/Feather';
import type { ComponentProps } from 'react';

export type FeatherName = ComponentProps<typeof Feather>['name'];

/** The stroke icons a category can wear; the key is stored in `category.icon`. */
export const CATEGORY_ICONS = [
  'home', 'zap', 'droplet', 'wifi', 'smartphone', 'shopping-cart',
  'coffee', 'truck', 'gift', 'heart', 'book', 'film',
  'music', 'briefcase', 'shield', 'tool', 'umbrella', 'globe',
  'users', 'scissors', 'activity', 'credit-card', 'star', 'map-pin',
  'tag', 'power', 'repeat', 'navigation', 'package', 'shopping-bag', 'trending-up', 'download', 'user', 'target',
] as const satisfies readonly FeatherName[];

/** One of the icons a category can wear. */
export type CategoryIconName = (typeof CATEGORY_ICONS)[number];
