// Undo of what is done on the Plan and to categories: on the phone's database, and on the web, where an answer can be lost.
import React from 'react';
import { StyleSheet } from 'react-native';
import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react-native';
import { createMemoryRepository } from '../../../src/data/memoryRepository';
import type { Repository } from '../../../src/data/repository';
import { today } from '../../../src/data/serviceUtils';
import { createServices, type Services } from '../../../src/data/services';
import { monthLabel } from '../../../src/domain/forecast';
import type { Assignment, Category, CategoryGroup, Transaction } from '../../../src/domain/types';
import { CategoryEditScreen } from '../../../src/features/categories/CategoryEditScreen';
import { CategoryListScreen } from '../../../src/features/categories/CategoryListScreen';
import { DataProvider, useDataReady } from '../../../src/features/data';
import { PlanScreen } from '../../../src/features/plan/PlanScreen';
import { SessionProvider } from '../../../src/features/session';
import { currentUndo, endUndo, setUndoHeight, takeUndo } from '../../../src/features/undo/undoOffer';
import { piecemeal } from '../../support/piecemeal';
import { testDeviceDb } from '../../support/sessionFakes';

jest.mock('../../../src/platform/fx', () => ({ fetchLiveRates: jest.fn(async () => ({})) }));
const mockBack = jest.fn();
jest.mock('expo-router', () => ({
  ...jest.requireActual('expo-router'),
  useFocusEffect: (cb: () => void) => jest.requireActual('react').useEffect(() => cb(), [cb]),
  useRouter: () => ({ push: jest.fn(), back: mockBack }),
}));

const MONTH = today().slice(0, 7);
let store: Repository;
let web: ReturnType<typeof piecemeal>;
let services: Services;
let ids: Record<string, string>;
const Ready = ({ children }: { children: React.ReactNode }) => (useDataReady() ? <>{children}</> : null);

/** 850,000; Groceries 200,000 of which 17,500 are spent; Rent needs 200,000 more; Fuel is overspent by 10,000. */
async function mount(what: (ids: Record<string, string>) => React.ReactNode, onWeb = false) {
  store = createMemoryRepository('b1');
  services = createServices(store, () => 1000);
  await services.seedBudget('Home', ['Groceries', 'Fuel', 'Rent']);
  ids = Object.fromEntries((await store.list<Category>('categories')).map((c) => [c.name, c.id]));
  const cash = await services.createAccount({ name: 'Cash', type: 'cash', currency: 'IQD', startingBalance: 850_000 });
  await services.updateCategory(ids.Rent, { target: { type: 'monthly', amount: 500_000 } });
  await services.assign(ids.Groceries, MONTH, 200_000);
  await services.assign(ids.Rent, MONTH, 300_000);
  await services.addTransaction({ accountId: cash.id, date: today(), amount: -17_500, categoryId: ids.Groceries });
  await services.addTransaction({ accountId: cash.id, date: today(), amount: -10_000, categoryId: ids.Fuel });
  web = piecemeal(store);
  await render(
    <SessionProvider client={null} deviceDb={testDeviceDb({ 'budget.id': 'b1' })}>
      <DataProvider repoFactory={() => (onWeb ? web.repo : store)}>
        <Ready>{what(ids)}</Ready>
      </DataProvider>
    </SessionProvider>,
  );
}
const plan = async (onWeb = false) => {
  await mount(() => <PlanScreen />, onWeb);
  await screen.findByText('IQD 350,000');
};
const press = (name: string | RegExp) => fireEvent.press(screen.getByRole('button', { name }));
const amounts = async (month = MONTH) => {
  const rows = await store.list<Assignment>('assignments', { month });
  return ['Groceries', 'Rent', 'Fuel'].map((n) => rows.find((a) => a.categoryId === ids[n])?.amountIqd ?? 0);
};
const START = [200_000, 300_000, 0];
const done = () => currentUndo()?.words?.done;
const undo = async () => act(async () => void (await takeUndo()));
const type = async (...keys: string[]) => {
  for (const k of keys) await fireEvent.press(within(screen.getByTestId('assign-sheet')).getByRole('button', { name: k }));
};
const openSheet = async (row: RegExp) => {
  await press(row);
  await screen.findByTestId('assign-sheet');
};
const confirm = () => fireEvent.press(within(screen.getByTestId('assign-sheet')).getByRole('button', { name: 'Assign' }));
/** The next write arrives or not, and then the connection is gone. */
const lose = (isWritten: boolean) => Object.assign(web.cut, { at: 1, n: 0, isWritten, goesDown: true });
const mend = () => Object.assign(web.cut, { at: Infinity, isWritten: false, goesDown: false, isDown: false, n: 0 });
/** What waits comes: a promise that was not awaited, and what it draws. */
const settled = () => act(async () => void (await new Promise((r) => setTimeout(r, 20))));

beforeEach(() => mockBack.mockClear());
afterEach(() => act(async () => {
  setUndoHeight(0);
  endUndo();
}));

test('assign: what was typed, and Undo; the same amount again offers nothing', async () => {
  await plan();
  await openSheet(/^Fuel,/);
  await type('5', '000');
  await confirm();
  await waitFor(() => expect(done()).toBe('IQD 5,000 assigned to Fuel'));
  expect(screen.queryByTestId('assign-sheet')).toBeNull();
  await undo();
  expect(await amounts()).toEqual(START);
  expect(await screen.findByText('IQD 350,000')).toBeTruthy();
  await openSheet(/^Groceries,/);
  await confirm();
  await waitFor(() => expect(screen.queryByTestId('assign-sheet')).toBeNull());
  expect(currentUndo()).toBeNull();
});

test('move and cover: from where to where', async () => {
  await plan();
  await openSheet(/^Groceries,/);
  await press('Move money');
  await press('To Rent');
  await press('Confirm');
  await waitFor(() => expect(done()).toBe('IQD 182,500 moved from Groceries to Rent'));
  expect(await amounts()).toEqual([17_500, 482_500, 0]);
  await undo();
  expect(await amounts()).toEqual(START);
  await openSheet(/^Fuel,/);
  await press('Cover overspending');
  await press('From Groceries');
  await press('Confirm');
  await waitFor(() => expect(done()).toBe('IQD 10,000 moved from Groceries to Fuel'));
  await undo();
  expect(await amounts()).toEqual(START);
});

test('auto-assign: one undo for all of it', async () => {
  await plan();
  await act(async () => void (await services.updateCategory(ids.Groceries, { target: { type: 'monthly', amount: 210_000 } })));
  await fireEvent.press(await screen.findByRole('button', { name: 'Assign' }));
  await press(/^Underfunded, 210,000/);
  await waitFor(() => expect(done()).toBe('IQD 210,000 assigned to 2 categories'));
  expect(await amounts()).toEqual([210_000, 500_000, 0]);
  await undo();
  expect(await amounts()).toEqual(START);
});

test('another month is named, and undone also after the Plan went back to this one', async () => {
  await plan();
  await press('Next month');
  const next = `${MONTH.slice(5) === '12' ? Number(MONTH.slice(0, 4)) + 1 : MONTH.slice(0, 4)}-${String((Number(MONTH.slice(5)) % 12) + 1).padStart(2, '0')}`;
  await screen.findByRole('button', { name: 'Rent, available 300,000' });
  await openSheet(/^Rent,/);
  await type('7', '000');
  await confirm();
  await waitFor(() => expect(done()).toBe(`IQD 7,000 assigned to Rent in ${monthLabel(next)}`));
  expect(await amounts(next)).toEqual([0, 7_000, 0]);
  await press('Previous month');
  await undo();
  expect([await amounts(next), await amounts()]).toEqual([[0, 0, 0], START]);
});

test('changed meanwhile: it says which, and nothing is undone', async () => {
  await plan();
  await openSheet(/^Groceries,/);
  await press('Move money');
  await press('To Rent');
  await press('Confirm');
  await waitFor(() => expect(done()).toBeTruthy());
  await act(async () => void (await services.assign(ids.Rent, MONTH, 1)));
  await undo();
  expect(currentUndo()).toMatchObject({ state: 'refused', message: "The amount for Rent was changed meanwhile, so this isn't undone." });
  expect(await amounts()).toEqual([17_500, 1, 0]);
});

test('the lists leave room for the bar below their last row', async () => {
  const list = () => screen.getByTestId('plan-list').props.contentContainerStyle;
  await plan();
  const paddingOf = (style: unknown) => (StyleSheet.flatten(style as never) as { paddingBottom: number }).paddingBottom;
  const free = paddingOf(list());
  await act(async () => setUndoHeight(70));
  expect(paddingOf(list())).toBe(free + 70);
  await act(async () => setUndoHeight(0));
  expect(paddingOf(list())).toBe(free);
});

describe('on the web', () => {
  test.each([true, false])('a move without an answer (arrived: %s): the sheet stays and says so, trying again moves it once', async (isWritten) => {
    await plan(true);
    await openSheet(/^Fuel,/);
    await press('Cover overspending');
    await press('From Groceries');
    lose(isWritten);
    await press('Confirm');
    expect(await screen.findByText("The server didn't answer, so this may be done already. You can try again, or close this and undo it.")).toBeTruthy();
    expect(currentUndo()).toBeNull(); // the sheet covers it
    mend();
    await press('Confirm');
    await waitFor(() => expect(screen.queryByTestId('move-sheet')).toBeNull());
    expect(done()).toBe('IQD 10,000 moved from Groceries to Fuel');
    expect(await amounts()).toEqual([190_000, 300_000, 10_000]);
    await undo();
    expect(await amounts()).toEqual(START);
  });

  test.each([true, false])('closed instead (arrived: %s): Undo is offered then, and finds out', async (isWritten) => {
    await plan(true);
    await openSheet(/^Fuel,/);
    await type('5', '000');
    lose(isWritten);
    await confirm();
    await screen.findByText(/may be done already/);
    await fireEvent.press(screen.getByLabelText('Close sheet'));
    await waitFor(() => expect(done()).toBe('IQD 5,000 may be assigned to Fuel'));
    await undo();
    expect(currentUndo()).toMatchObject({ state: 'failed' });
    mend();
    await undo();
    expect(currentUndo()).toBeNull();
    expect(await amounts()).toEqual(START);
  });

  test.each([true, false])('auto-assign, tried again after the budget was read again or not (read: %s), adds nothing twice', async (isRead) => {
    await plan(true);
    await press('Assign');
    lose(true);
    await press(/^Underfunded, 200,000/);
    await screen.findByText(/may be done already/);
    mend();
    if (isRead) {
      await act(async () => web.refresh());
      await settled();
      expect(screen.getByRole('button', { name: 'Underfunded, 0' })).toBeTruthy();
      await fireEvent.press(screen.getByLabelText('Close sheet'));
      await waitFor(() => expect(done()).toBe('IQD 200,000 may be assigned to 1 category'));
    } else {
      await press(/^Underfunded, 200,000/);
      await waitFor(() => expect(done()).toBe('IQD 200,000 assigned to 1 category'));
    }
    expect(await amounts()).toEqual([200_000, 500_000, 0]);
    await undo();
    expect(await amounts()).toEqual(START);
  });

  test('a deletion that stopped half way: it says so, trying again ends it, and one Undo takes back all', async () => {
    await mount((x) => <CategoryEditScreen id={x.Fuel} />, true);
    await screen.findByLabelText('Category name');
    await settled();
    await press('Delete category');
    await press('Groceries');
    Object.assign(web.cut, { at: 2, n: 0 });
    await press('Delete and move');
    expect(await screen.findByText("The server didn't answer, so only a part of this is done. You can try again, or close this and undo it.")).toBeTruthy();
    expect(mockBack).not.toHaveBeenCalled();
    mend();
    await press('Delete and move');
    await waitFor(() => expect(mockBack).toHaveBeenCalled());
    expect(done()).toBe('Category Fuel deleted');
    expect(await store.get('categories', ids.Fuel)).toBeNull();
    await undo();
    expect((await store.list<Transaction>('transactions', { categoryId: ids.Fuel })).length).toBe(1);
    expect(await store.get('categories', ids.Fuel)).not.toBeNull();
  });

  test('a deletion whose last answer was lost: the category goes from the screen, and Undo is offered', async () => {
    await mount((x) => <CategoryEditScreen id={x.Fuel} />, true);
    await screen.findByLabelText('Category name');
    await settled();
    await press('Delete category');
    await press('Groceries');
    Object.assign(web.cut, { at: 2, n: 0, isWritten: true, goesDown: true });
    await press('Delete and move');
    await screen.findByText(/may be done already/);
    mend();
    await act(async () => web.refresh());
    await waitFor(() => expect(done()).toBe('Category Fuel may be deleted'));
    await undo();
    expect((await store.list<Transaction>('transactions', { categoryId: ids.Fuel })).length).toBe(1);
  });
});

describe('categories', () => {
  test.each([
    ['delete', 'Delete category', 'Delete and move', 'Category Rent deleted'],
    ['merge', 'Merge category', 'Merge', 'Category Rent merged into Groceries'],
  ])('%s, and Undo; a payment that was changed since is counted', async (_name, open, confirm, words) => {
    await mount((x) => <CategoryEditScreen id={x.Rent} />);
    const cash = (await store.list<{ id: string }>('accounts'))[0].id;
    const [a, b] = [1, 2].map((n) => services.addTransaction({ accountId: cash, date: today(), amount: -n, categoryId: ids.Rent }));
    const [first] = await Promise.all([a, b]);
    await screen.findByLabelText('Category name');
    await press(open);
    await press('Groceries');
    await press(confirm);
    await waitFor(() => expect(mockBack).toHaveBeenCalled());
    expect(done()).toBe(words);
    expect(currentUndo()?.words?.back).toBe('Category Rent is back.');
    expect(await amounts()).toEqual([500_000, 0, 0]);
    await act(async () => void (await services.updateTransaction(first.id, { categoryId: ids.Fuel })));
    await undo();
    expect(currentUndo()).toMatchObject({ state: 'refused', message: 'Category Rent is back. 1 payment stays as it is: changed meanwhile.' });
    expect(await amounts()).toEqual(START);
    expect(await store.get<Category>('categories', ids.Rent)).toMatchObject({ target: { type: 'monthly', amount: 500_000 } });
  });

  test('a group', async () => {
    await mount(() => <CategoryListScreen />);
    const trips = await act(() => services.createGroup('Trips'));
    await fireEvent.press(await screen.findByRole('button', { name: 'Delete group Trips' }));
    await waitFor(() => expect(done()).toBe('Group Trips deleted'));
    await undo();
    expect(await store.get<CategoryGroup>('category_groups', trips.id)).toMatchObject({ name: 'Trips' });
  });
});

test('words: an Arabic name keeps the line in order, one category is one, and 0 and less are said as they are', () => {
  const { assignedWords, autoWords, movedWords, categoryBackText } = require('../../../src/features/plan/undoWords');
  expect(movedWords(1_000, 'خواردن', 'Fun', MONTH).done).toBe('IQD 1,000 moved from \u2068خواردن\u2069 to Fun');
  expect(autoWords({ a: 1 }, MONTH, true).done).toBe('IQD 1 may be assigned to 1 category');
  expect(assignedWords(0, 'Fun', MONTH).done).toBe('IQD 0 assigned to Fun');
  expect(assignedWords(-5_000, 'Fun', '2024-02').done).toBe('IQD −5,000 assigned to Fun in February 2024');
  expect(categoryBackText('Fun', 0)).toBeUndefined();
  expect(categoryBackText('Fun', 2)).toBe('Category Fun is back. 2 payments stay as they are: changed meanwhile.');
});
