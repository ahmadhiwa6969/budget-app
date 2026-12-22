import type { BudgetSetting } from './types';
import { uuidv5 } from './uuid5';

export const BUDGET_SETTINGS_NAMESPACE = 'c4a8e2f1-6b3d-4d9e-8f27-1a5b9c3e7d60';
export const BILL_DISMISSED_PREFIX = 'bill-dismissed:';

/** One row per (budget, key) on every device, so concurrent writes of a key converge on one row. */
export const budgetSettingId = (budgetId: string, key: string): string =>
  uuidv5(budgetId + '|' + key, BUDGET_SETTINGS_NAMESPACE);

export const billSettingKey = (billKey: string): string => BILL_DISMISSED_PREFIX + billKey;

/** Bill keys the user marked "Not a bill": live rows with the prefix and value '1', prefix stripped. */
export function dismissedBillKeys(settings: BudgetSetting[]): Set<string> {
  const keys = new Set<string>();
  for (const s of settings)
    if (!s.deleted && s.value === '1' && s.key.startsWith(BILL_DISMISSED_PREFIX))
      keys.add(s.key.slice(BILL_DISMISSED_PREFIX.length));
  return keys;
}
