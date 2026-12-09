import type { Category } from './types';

export const SYSTEM_GROUP = 'System';
export const FEES_GROUP = 'Fees & charges';
export const MONEY_OWED_GROUP = 'Money owed';

/**
 * Categories every budget gets. RTA and Rate change live in the hidden System group; Bank fees is
 * a real spending category, so it lives in its own visible "Fees & charges" group.
 */
export const SYSTEM_CATEGORIES: {
  name: string;
  group: string;
  systemKey: NonNullable<Category['systemKey']>;
  hidden: boolean;
}[] = [
  { name: 'Inflow: Ready to Assign', group: SYSTEM_GROUP, systemKey: 'rta', hidden: true },
  { name: 'Rate change', group: SYSTEM_GROUP, systemKey: 'fx_rate_change', hidden: true },
  { name: 'Bank fees', group: FEES_GROUP, systemKey: 'bank_fees', hidden: false },
];

const systemIn = (group: string) => SYSTEM_CATEGORIES.filter((c) => c.group === group).map((c) => c.name);

/** The spec's starter list (section 7), plus the always-created System and Fees & charges groups. */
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
  { group: SYSTEM_GROUP, categories: systemIn(SYSTEM_GROUP) },
  { group: FEES_GROUP, categories: systemIn(FEES_GROUP) },
];

/** Groups created on every seed regardless of selection (all their categories are created). */
export const ALWAYS_GROUPS = new Set([MONEY_OWED_GROUP, SYSTEM_GROUP, FEES_GROUP]);
