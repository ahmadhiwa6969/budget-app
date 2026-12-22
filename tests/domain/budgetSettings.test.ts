import {
  BILL_DISMISSED_PREFIX,
  billSettingKey,
  budgetSettingId,
  dismissedBillKeys,
} from '../../src/domain/budgetSettings';
import type { BudgetSetting } from '../../src/domain/types';

const row = (key: string, value: string, deleted = false): BudgetSetting => ({
  id: budgetSettingId('b1', key),
  budgetId: 'b1',
  updatedAt: '2026-12-21T10:00:00.000Z',
  deleted,
  key,
  value,
});

test('ids are deterministic per budget and key', () => {
  expect(budgetSettingId('b1', 'k')).toBe(budgetSettingId('b1', 'k'));
  expect(budgetSettingId('b1', 'k')).not.toBe(budgetSettingId('b2', 'k'));
  expect(budgetSettingId('b1', 'k')).not.toBe(budgetSettingId('b1', 'j'));
  expect(budgetSettingId('b1', 'k')).toMatch(/^[0-9a-f]{8}-[0-9a-f]{4}-5[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/);
  expect(billSettingKey('month|IQD|p:pE')).toBe('bill-dismissed:month|IQD|p:pE');
  expect(BILL_DISMISSED_PREFIX).toBe('bill-dismissed:');
});

test('dismissedBillKeys keeps live prefixed rows with value 1', () => {
  const rows = [
    row('bill-dismissed:a', '1'),
    row('bill-dismissed:b', '0'),
    row('other', '1'),
    row('bill-dismissed:c', '1', true),
  ];
  expect(dismissedBillKeys(rows)).toEqual(new Set(['a']));
});
