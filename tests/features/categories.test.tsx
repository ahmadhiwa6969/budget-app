import React, { useEffect, useState } from 'react';
import { act, fireEvent, render, screen, waitFor } from '@testing-library/react-native';
import type { Repository } from '../../src/data/repository';
import type { Services } from '../../src/data/services';
import type { Category, CategoryGroup, Transaction } from '../../src/domain/types';
import { DataProvider, useDataReady, useRepo, useServices } from '../../src/features/data';
import { SessionProvider } from '../../src/features/session';
import { CategoryEditScreen } from '../../src/features/categories/CategoryEditScreen';
import { CategoryListScreen } from '../../src/features/categories/CategoryListScreen';
import { PlanScreen } from '../../src/features/plan/PlanScreen';
import { testDeviceDb } from '../support/sessionFakes';

const mockPush = jest.fn();
const mockBack = jest.fn();
jest.mock('expo-router', () => ({
  ...jest.requireActual('expo-router'),
  useFocusEffect: (cb: () => void) => jest.requireActual('react').useEffect(() => cb(), [cb]),
  useRouter: () => ({ push: mockPush, back: mockBack }),
}));

type Ids = Record<string, string>;
type Out = { services?: Services; repo?: Repository };

/** Seeds a budget (Bills, Everyday groups with Groceries / Fuel / Rent) once data is ready, then renders `ui`. */
function Seeded({ out, ui }: { out: Out; ui: (ids: Ids) => React.ReactNode }) {
  const services = useServices();
  const repo = useRepo();
  out.services = services;
  out.repo = repo;
  const [ids, setIds] = useState<Ids | null>(null);
  useEffect(() => {
    (async () => {
      await services.seedBudget('Home', ['Groceries', 'Fuel', 'Rent']);
      const found: Ids = {};
      for (const c of await repo.list<Category>('categories')) found[c.name] = c.id;
      for (const g of await repo.list<CategoryGroup>('category_groups')) found[`group:${g.name}`] = g.id;
      setIds(found);
    })();
  }, [services, repo]);
  return ids ? <>{ui(ids)}</> : null;
}
function Gate({ out, ui }: { out: Out; ui: (ids: Ids) => React.ReactNode }) {
  return useDataReady() ? <Seeded out={out} ui={ui} /> : null;
}

async function mount(ui: (ids: Ids) => React.ReactNode) {
  const out: Out = {};
  await render(
    <SessionProvider client={null} deviceDb={testDeviceDb({ 'budget.id': 'b1' })}>
      <DataProvider>
        <Gate out={out} ui={ui} />
      </DataProvider>
    </SessionProvider>,
  );
  await waitFor(() => expect(out.repo).toBeDefined());
  const { services, repo } = out as Required<Out>;
  const byName = async (n: string) => (await repo.list<Category>('categories')).find((c) => c.name === n);
  return { services, repo, byName };
}

const press = async (name: string | RegExp) => fireEvent.press(screen.getByRole('button', { name }));
const typeName = async (label: string, text: string) => fireEvent.changeText(screen.getByLabelText(label), text);

describe('category management', () => {
  beforeEach(() => {
    mockPush.mockClear();
    mockBack.mockClear();
  });

  test('create category in group appears on plan', async () => {
    const { byName } = await mount((ids) => (
      <>
        <CategoryEditScreen id="new" groupId={ids['group:Everyday']} />
        <PlanScreen />
      </>
    ));
    await screen.findByLabelText('Category name');
    await typeName('Category name', '  Gym ');
    await press('Save category');
    expect(await screen.findByRole('button', { name: 'Gym, available 0' })).toBeTruthy();
    expect((await byName('Gym'))?.groupId).toBeTruthy();
    expect(mockBack).toHaveBeenCalled();
  });

  test('duplicate name in the same group is refused inline', async () => {
    const { byName } = await mount((ids) => <CategoryEditScreen id="new" groupId={ids['group:Everyday']} />);
    await screen.findByLabelText('Category name');
    await typeName('Category name', 'groceries');
    await press('Save category');
    expect(await screen.findByText('A category with this name already exists in Everyday')).toBeTruthy();
    expect(mockBack).not.toHaveBeenCalled();
    expect(await byName('groceries')).toBeUndefined();
  });

  test('delete asks for replacement and moves transactions', async () => {
    const { services, repo, byName } = await mount((ids) => <CategoryEditScreen id={ids.Fuel} />);
    const fuel = (await byName('Fuel'))!;
    const groceries = (await byName('Groceries'))!;
    const cash = await services.createAccount({ name: 'Cash', type: 'cash', currency: 'IQD', startingBalance: 0 });
    const txn = await services.addTransaction({ accountId: cash.id, date: '2026-12-09', amount: -4000, categoryId: fuel.id });
    await screen.findByLabelText('Category name');
    await press('Delete category');
    expect(await screen.findByText('Move its transactions and assigned money to…')).toBeTruthy();
    // nothing is deleted until a replacement is picked and confirmed
    expect(screen.getByRole('button', { name: 'Delete and move' }).props.accessibilityState.disabled).toBe(true);
    expect(screen.queryByRole('button', { name: 'Fuel' })).toBeNull(); // itself is not offered
    expect(screen.queryByRole('button', { name: 'Inflow: Ready to Assign' })).toBeNull();
    await press('Groceries');
    await press('Delete and move');
    await waitFor(() => expect(mockBack).toHaveBeenCalled());
    expect(await repo.get<Category>('categories', fuel.id)).toBeNull();
    expect((await repo.get<Transaction>('transactions', txn.id))!.categoryId).toBe(groceries.id);
  });

  test('merge moves transactions into the chosen category', async () => {
    const { services, repo, byName } = await mount((ids) => <CategoryEditScreen id={ids.Rent} />);
    const rent = (await byName('Rent'))!;
    const fuel = (await byName('Fuel'))!;
    const cash = await services.createAccount({ name: 'Cash', type: 'cash', currency: 'IQD', startingBalance: 0 });
    const txn = await services.addTransaction({ accountId: cash.id, date: '2026-12-09', amount: -9000, categoryId: rent.id });
    await screen.findByLabelText('Category name');
    await press('Merge category');
    expect(await screen.findByText('Merge into…')).toBeTruthy();
    await press('Fuel');
    await press('Merge');
    await waitFor(() => expect(mockBack).toHaveBeenCalled());
    expect(await repo.get<Category>('categories', rent.id)).toBeNull();
    expect((await repo.get<Transaction>('transactions', txn.id))!.categoryId).toBe(fuel.id);
  });

  test('weekly target saves weekday', async () => {
    const { byName } = await mount((ids) => <CategoryEditScreen id={ids.Groceries} />);
    await screen.findByLabelText('Category name');
    await press('Weekly');
    for (const k of ['5', '000']) await press(k);
    await press('Wed');
    await press('Save target');
    await waitFor(async () =>
      expect((await byName('Groceries'))!.target).toEqual({ type: 'weekly', amount: 5000, weekday: 3 }),
    );
  });

  test('by-date target saves the chosen month and a zero amount is refused', async () => {
    const { byName } = await mount((ids) => <CategoryEditScreen id={ids.Rent} />);
    await screen.findByLabelText('Category name');
    await press('By date');
    await press('Save target');
    expect(await screen.findByText('Enter an amount above 0')).toBeTruthy();
    expect((await byName('Rent'))!.target).toBeNull();
    for (const k of ['2', '000']) await press(k);
    await press('Next month');
    await press('Save target');
    await waitFor(async () => expect((await byName('Rent'))!.target?.type).toBe('by_date'));
    const t = (await byName('Rent'))!.target as { amount: number; date: string };
    expect(t.amount).toBe(2000);
    expect(t.date).toMatch(/^\d{4}-\d{2}$/);
  });

  test('remove target clears it', async () => {
    const { services, byName } = await mount((ids) => <CategoryEditScreen id={ids.Rent} />);
    await act(async () => {
      await services.updateCategory((await byName('Rent'))!.id, { target: { type: 'monthly', amount: 500_000 } });
    });
    await screen.findByLabelText('Category name');
    await screen.findByText('500,000 monthly');
    await press('Remove target');
    await waitFor(async () => expect((await byName('Rent'))!.target).toBeNull());
  });

  test('icon and colour are stored on the category', async () => {
    const { byName } = await mount((ids) => <CategoryEditScreen id={ids.Fuel} />);
    await screen.findByLabelText('Category name');
    await press('Icon gift');
    await press('Colour #2A6FB0');
    await press('Save category');
    await waitFor(async () => expect((await byName('Fuel'))!.icon).toBe('gift'));
    expect((await byName('Fuel'))!.color).toBe('#2A6FB0');
  });

  test('add person creates Lent to Karwan', async () => {
    const { byName } = await mount(() => <CategoryListScreen />);
    await screen.findByText('Money owed');
    expect(screen.queryByRole('button', { name: 'Add category to Money owed' })).toBeNull();
    await press('Add person');
    await press('Save'); // empty name refused
    expect(await screen.findByText('Name is required')).toBeTruthy();
    await typeName('Name', ' Karwan ');
    await press('Save');
    await waitFor(async () => expect(await byName('Lent to Karwan')).toBeDefined());
    expect(await screen.findByText('Lent to Karwan')).toBeTruthy();
  });

  test('list hides system rows, reorders with buttons and toggles hidden items', async () => {
    const { repo, byName } = await mount(() => <CategoryListScreen />);
    await screen.findByText('Groceries');
    expect(screen.queryByText('Inflow: Ready to Assign')).toBeNull();
    expect(screen.queryByText('System')).toBeNull();
    // Everyday: Groceries then Fuel -> move Fuel up
    await press('Move Fuel up');
    await waitFor(async () => {
      const [g, f] = [(await byName('Groceries'))!, (await byName('Fuel'))!];
      expect(f.sort).toBeLessThan(g.sort);
    });
    // hide a category from its editor route target: row opens the editor
    await press('Edit Rent');
    expect(mockPush).toHaveBeenCalledWith(expect.objectContaining({ params: expect.objectContaining({ id: (await byName('Rent'))!.id }) }));
    await act(async () => {
      const rent = (await byName('Rent'))!;
      await repo.upsert<Category>('categories', { ...rent, hidden: true });
    });
    await waitFor(() => expect(screen.queryByText('Rent')).toBeNull());
    await fireEvent(screen.getByLabelText('Show hidden'), 'valueChange', true);
    expect(await screen.findByText('Rent')).toBeTruthy();
  });

  test('new group and empty group deletion', async () => {
    const { repo } = await mount(() => <CategoryListScreen />);
    await screen.findByText('Groceries');
    await press('New group');
    await typeName('Name', 'Pets');
    await press('Save');
    expect(await screen.findByText('Pets')).toBeTruthy();
    await press('Delete group Pets');
    await waitFor(async () =>
      expect((await repo.list<CategoryGroup>('category_groups')).some((g) => g.name === 'Pets')).toBe(false),
    );
  });
});
