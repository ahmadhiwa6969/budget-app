import { theme } from '../ui/theme';
import type { CategoryIconName } from '../features/categories/icons';

export type CategoryLook = { icon: CategoryIconName; color: string };

/** Deliberate icon for every starter and system category. */
export const NAME_ICONS: Record<string, CategoryIconName> = {
  Rent: 'home',
  Generator: 'power',
  'National electricity': 'zap',
  Water: 'droplet',
  Internet: 'wifi',
  'Mobile top-up': 'smartphone',
  Subscriptions: 'repeat',
  Groceries: 'shopping-cart',
  'Eating out': 'coffee',
  Fuel: 'truck',
  'Taxi & transport': 'navigation',
  Household: 'package',
  Clothing: 'shopping-bag',
  'Health & pharmacy': 'activity',
  'Personal care': 'scissors',
  Education: 'book',
  'Gifts & occasions': 'gift',
  'Family support': 'users',
  'Charity & zakat': 'heart',
  Maintenance: 'tool',
  'Registration & insurance': 'shield',
  Entertainment: 'film',
  Hobbies: 'music',
  Travel: 'globe',
  'Emergency fund': 'umbrella',
  'Inflow: Ready to Assign': 'download',
  'Rate change': 'trending-up',
  'Bank fees': 'credit-card',
};

const GROUP_ICONS: Record<string, CategoryIconName> = {
  Bills: 'home',
  Everyday: 'shopping-cart',
  Personal: 'user',
  Social: 'users',
  Car: 'truck',
  Fun: 'star',
  Goals: 'target',
  'Money owed': 'user',
  'Fees & charges': 'credit-card',
};

/** Indexes into theme.categoryColors (green, blue, teal, amber, orange, red, purple, slate). */
const GROUP_COLORS: Record<string, number> = {
  Bills: 1,
  Everyday: 0,
  Personal: 6,
  Social: 4,
  Car: 2,
  Fun: 3,
  Goals: 0,
  'Money owed': 5,
  System: 7,
  'Fees & charges': 7,
};

function hash(s: string): number {
  let h = 0;
  for (const ch of s) h = (h * 31 + ch.codePointAt(0)!) >>> 0;
  return h;
}

/** The icon and colour a category wears until the user picks its own. Deterministic. */
export function defaultLook(name: string, groupName: string | null): CategoryLook {
  const palette = theme.categoryColors;
  const idx = groupName === null ? 7 : (GROUP_COLORS[groupName] ?? hash(groupName) % palette.length);
  return {
    icon: NAME_ICONS[name] ?? (groupName ? GROUP_ICONS[groupName] : undefined) ?? 'tag',
    color: palette[idx],
  };
}
