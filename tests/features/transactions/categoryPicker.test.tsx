import React from 'react';
import { fireEvent, render, screen } from '@testing-library/react-native';
import type { Category, CategoryGroup, Transaction } from '../../../src/domain/types';
import { CategoryList, CategoryPicker } from '../../../src/features/transactions/CategoryPicker';

const base = { budgetId: 'b1', updatedAt: '2026-12-01T00:00:00Z', deleted: false };
const NOW = '2026-12-11';
const group = (id: string, name: string, sort: number, over: Partial<CategoryGroup> = {}): CategoryGroup => ({ ...base, id, name, sort, hidden: false, ...over });
const cat = (id: string, groupId: string, sort: number, over: Partial<Category> = {}): Category => ({
  ...base, id, groupId, name: id, sort, hidden: false, icon: null, color: null, systemKey: null, target: null, ...over,
});
let n = 0;
const tx = (categoryId: string, over: Partial<Transaction> = {}): Transaction => ({
  ...base, id: `t${n++}`, accountId: 'a', date: '2026-12-05', time: null, amount: -1000, amountIqd: -1000, rateMilli: 1000, payeeId: null,
  categoryId, name: null, kind: 'normal', transferPeerId: null, transferAccountId: null, cleared: 'uncleared', approved: true,
  categorySource: 'manual', flag: null, scheduleId: null, ...over,
});

const groups = [
  group('gS', 'System', 0, { hidden: true }),
  group('gE', 'Everyday', 1),
  group('gB', 'Bills', 2),
  group('gH', 'Hidden group', 3, { hidden: true }),
  group('gX', 'Empty group', 4),
];
const categories = [
  cat('rta', 'gS', 0, { name: 'Inflow: Ready to Assign', systemKey: 'rta', hidden: true }),
  cat('Groceries', 'gE', 1),
  cat('Fuel', 'gE', 2),
  cat('Rent', 'gB', 1),
  cat('Secret', 'gH', 1),
];

async function mount(over: Record<string, unknown> = {}) {
  const onPick = jest.fn();
  await render(
    <CategoryPicker categories={categories} groups={groups} transactions={[]} now={NOW} onPick={onPick} onClose={() => {}} {...over} />,
  );
  return { onPick };
}

describe('CategoryPicker', () => {
  test('shows most-used row and group tiles', async () => {
    const transactions = [tx('Rent'), tx('Rent'), tx('Fuel')];
    await mount({ transactions });
    expect(screen.getByText('Most used')).toBeTruthy();
    expect(screen.getByRole('button', { name: 'Rent' })).toBeTruthy();
    expect(screen.getByRole('button', { name: 'Fuel' })).toBeTruthy();
    expect(screen.getByRole('button', { name: 'Everyday' })).toBeTruthy();
    expect(screen.getByRole('button', { name: 'Bills' })).toBeTruthy();
    expect(screen.queryByRole('button', { name: 'Ready to Assign' })).toBeNull();
  });

  test("tapping a tile lists only that group's categories; back returns", async () => {
    const { onPick } = await mount();
    await fireEvent.press(screen.getByRole('button', { name: 'Everyday' }));
    expect(screen.getByRole('button', { name: 'Groceries' })).toBeTruthy();
    expect(screen.getByRole('button', { name: 'Fuel' })).toBeTruthy();
    expect(screen.queryByRole('button', { name: 'Rent' })).toBeNull();
    expect(screen.queryByRole('button', { name: 'Bills' })).toBeNull();
    await fireEvent.press(screen.getByRole('button', { name: 'Back' }));
    expect(screen.getByRole('button', { name: 'Bills' })).toBeTruthy();
    await fireEvent.press(screen.getByRole('button', { name: 'Bills' }));
    await fireEvent.press(screen.getByRole('button', { name: 'Rent' }));
    expect(onPick).toHaveBeenCalledWith('Rent');
  });

  test('empty, hidden and System groups have no tile', async () => {
    await mount();
    expect(screen.queryByRole('button', { name: 'Empty group' })).toBeNull();
    expect(screen.queryByRole('button', { name: 'Hidden group' })).toBeNull();
    expect(screen.queryByRole('button', { name: 'System' })).toBeNull();
  });

  test('hidden/deleted category never in most-used', async () => {
    const cs = [...categories, cat('Gone', 'gE', 3, { deleted: true }), cat('Tucked', 'gE', 4, { hidden: true })];
    const transactions = [tx('Gone'), tx('Gone'), tx('Gone'), tx('Tucked'), tx('Tucked'), tx('Secret'), tx('Groceries')];
    await mount({ categories: cs, transactions });
    expect(screen.getByRole('button', { name: 'Groceries' })).toBeTruthy();
    expect(screen.queryByRole('button', { name: 'Gone' })).toBeNull();
    expect(screen.queryByRole('button', { name: 'Tucked' })).toBeNull();
    expect(screen.queryByRole('button', { name: 'Secret' })).toBeNull();
  });

  test('inflow mode ranks categories by inflows (the widget income chips rule), not expenses', async () => {
    const transactions = [
      tx('Rent'), tx('Rent'), tx('Rent'), // expenses: ignored in inflow mode
      tx('Fuel', { amount: 5000, amountIqd: 5000 }),
      tx('Groceries', { amount: 2000, amountIqd: 2000 }),
      tx('Groceries', { amount: 2000, amountIqd: 2000 }),
      tx('Fuel', { amount: 5000, amountIqd: 5000, date: '2026-09-01' }), // outside 60 days
    ];
    await mount({ transactions, inflow: true, allowReadyToAssign: true });
    const tiles = screen.getAllByRole('button').map((b) => b.props.accessibilityLabel);
    const most = tiles.slice(0, tiles.indexOf('Ready to Assign'));
    expect(screen.getByText('Most used')).toBeTruthy();
    expect(most).toEqual(['Groceries', 'Fuel']);
  });

  test('no most-used row when there is no usage', async () => {
    await mount();
    expect(screen.queryByText('Most used')).toBeNull();
  });

  test('search shows a flat list', async () => {
    const { onPick } = await mount();
    await fireEvent.changeText(screen.getByLabelText('Search categories'), 'ro');
    expect(screen.getByRole('button', { name: 'Groceries' })).toBeTruthy();
    expect(screen.queryByRole('button', { name: 'Rent' })).toBeNull();
    expect(screen.queryByRole('button', { name: 'Everyday' })).toBeNull();
    await fireEvent.press(screen.getByRole('button', { name: 'Groceries' }));
    expect(onPick).toHaveBeenCalledWith('Groceries');
  });

  test('Ready to Assign tile comes first only when allowed and picks directly', async () => {
    const { onPick } = await mount({ allowReadyToAssign: true });
    await fireEvent.press(screen.getByRole('button', { name: 'Ready to Assign' }));
    expect(onPick).toHaveBeenCalledWith('rta');
  });

  test('existing callers: allowReadyToAssign on CategoryList; CategoryList picks inside a group', async () => {
    const onPick = jest.fn();
    await render(<CategoryList categories={categories} groups={groups} allowReadyToAssign onPick={onPick} />);
    expect(screen.getByRole('button', { name: 'Ready to Assign' })).toBeTruthy();
    await fireEvent.press(screen.getByRole('button', { name: 'Everyday' }));
    await fireEvent.press(screen.getByRole('button', { name: 'Fuel' }));
    expect(onPick).toHaveBeenCalledWith('Fuel');
  });
});
