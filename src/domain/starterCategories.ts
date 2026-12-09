import type { Category } from './types';

export const SYSTEM_GROUP = 'System';
export const MONEY_OWED_GROUP = 'Money owed';

/** System categories (in the hidden System group). Bank fees is a real spending category, so it is visible. */
export const SYSTEM_CATEGORIES: {
  name: string;
  systemKey: NonNullable<Category['systemKey']>;
  hidden: boolean;
}[] = [
  { name: 'Inflow: Ready to Assign', systemKey: 'rta', hidden: true },
  { name: 'Bank fees', systemKey: 'bank_fees', hidden: false },
  { name: 'Rate change', systemKey: 'fx_rate_change', hidden: true },
];

/** The spec's starter list (section 7), plus the System group. */
export const STARTER_CATEGORIES: { group: string; categories: string[] }[] = [
  {
    group: 'Bills',
    categories: ['Rent', 'Generator', 'National electricity', 'Water', 'Internet', 'Mobile top-up', 'Subscriptions'],
  },
  { group: 'Everyday', categories: ['Groceries', 'Eating out', 'Fuel', 'Taxi & transport', 'Household'] },
  { group: 'Personal', categories: ['Clothing', 'Health & pharmacy', 'Personal care', 'Education'] },
  { group: 'Social', categories: ['Gifts & occasions', 'Family support', 'Charity & zakat'] },
  { group: 'Car', categories: ['Maintenance', 'Registration & insurance'] },
  { group: 'Fun', categories: ['Entertainment', 'Hobbies', 'Travel'] },
  { group: 'Goals', categories: ['Emergency fund'] },
  { group: MONEY_OWED_GROUP, categories: [] },
  { group: SYSTEM_GROUP, categories: SYSTEM_CATEGORIES.map((c) => c.name) },
];
