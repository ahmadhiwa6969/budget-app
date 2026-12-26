// The web, where a part of the requests can fail: the bar with services that do so.
import React, { useMemo, useState } from 'react';
import { act, fireEvent, render, screen } from '@testing-library/react-native';
import type { Transaction } from '../../../src/domain/types';

const mockServices = { deleteMany: jest.fn(), changeCategory: jest.fn(), undoDeletions: jest.fn(async () => ({ back: 3, cant: [] })), undoCategoryChange: jest.fn() };
jest.mock('../../../src/features/data', () => ({ useServices: () => mockServices, useBudgetOrRetry: () => ({ view: null }) }));
jest.mock('../../../src/features/shared/useRows', () => ({ useRows: () => [] }));
jest.mock('../../../src/ui/painted', () => ({ painted: async () => {} }));

jest.mock('../../../src/features/transactions/CategoryPicker', () => {
  const { Button } = require('../../../src/ui/components');
  return { CategoryPicker: ({ onPick }: { onPick: (id: string) => void }) => <Button label="Pick food" onPress={() => onPick('food')} /> };
});

import { ManyBar } from '../../../src/features/many/ManyBar';
import { SelectButton, SelectionHeader } from '../../../src/features/many/SelectionHeader';
import { useSelection } from '../../../src/features/many/useSelection';
import { currentUndo, endUndo, takeUndo } from '../../../src/features/undo/undoOffer';

const row = (id: string) => ({ id, accountId: 'a', amount: -5, kind: 'normal', cleared: 'uncleared', approved: true, transferPeerId: null, categoryId: null }) as Transaction;
let setRows: (r: Transaction[]) => void;
function List() {
  const [transactions, set] = useState(() => ['1', '2', '3'].map(row));
  setRows = set;
  const selection = useSelection(transactions);
  const ledger = useMemo(() => ({ transactions, accounts: [], categories: [], payees: [] }), [transactions]);
  return (
    <>
      {selection.isOn ? <SelectionHeader selection={selection} /> : <SelectButton selection={selection} />}
      <ManyBar selection={selection} ledger={ledger} />
    </>
  );
}
const press = (name: string) => fireEvent.press(screen.getByRole('button', { name }));
afterEach(() => act(async () => endUndo()));

afterEach(() => Object.values(mockServices).forEach((f) => f.mockClear()));
const chooseAll = async () => {
  await render(<List />);
  await press('Select');
  await press('Select all');
};
/** The first payment is deleted, the others not. */
const first = { count: 1, undo: ['x'], failed: { ids: ['2', '3'], left: 2, unsure: 0 } };
const deleteFirst = async () => {
  mockServices.deleteMany.mockImplementationOnce(async () => {
    setRows([row('2'), row('3')]);
    return first;
  });
  await press('Delete');
  await press('Delete 3 payments');
  await screen.findByText(/^1 payment was deleted/);
};

test('a part that failed: it says how many are done, those left stay chosen; trying again, one undo takes back all of it', async () => {
  await chooseAll();
  await deleteFirst();
  expect(screen.getByText('1 payment was deleted. The other 2 were not: they are still selected, and you can try again.')).toBeTruthy();
  expect(screen.getByText('2 selected')).toBeTruthy();
  expect(currentUndo()?.words?.done).toBe('1 payment deleted');
  expect(mockServices.deleteMany).toHaveBeenLastCalledWith(['1', '2', '3'], null);
  mockServices.deleteMany.mockResolvedValueOnce({ count: 3, undo: ['x', 'y'], failed: null });
  await press('Delete');
  expect(screen.queryByText(/were not/)).toBeNull();
  await press('Delete 2 payments');
  expect(mockServices.deleteMany).toHaveBeenLastCalledWith(['2', '3'], first);
  expect(await screen.findByRole('button', { name: 'Select' })).toBeTruthy();
  expect(currentUndo()?.words?.done).toBe('3 payments deleted');
  await act(async () => void (await takeUndo()));
  expect(mockServices.undoDeletions).toHaveBeenLastCalledWith(['x', 'y']);
});

test('trying again without an answer: the earlier undo stays, and it does not say that nothing was deleted', async () => {
  await chooseAll();
  await deleteFirst();
  mockServices.deleteMany.mockRejectedValueOnce(new Error('offline'));
  await press('Delete');
  await press('Delete 2 payments');
  expect(await screen.findByText("The server didn't answer. You can try again.")).toBeTruthy();
  expect(currentUndo()?.words?.done).toBe('1 payment deleted');
  expect(screen.getByText('2 selected')).toBeTruthy();
});

test('another action, and one after a new choice, starts afresh', async () => {
  await chooseAll();
  await deleteFirst();
  mockServices.changeCategory.mockResolvedValueOnce({ count: 2, undo: { rows: [] }, failed: null });
  await press('Category');
  await press('Pick food');
  expect(mockServices.changeCategory).toHaveBeenLastCalledWith(['2', '3'], 'food', null);
  expect(currentUndo()?.words?.done).toBe('2 payments changed');
  await screen.findByRole('button', { name: 'Select' });
  await press('Select');
  await press('Select all');
  mockServices.deleteMany.mockResolvedValueOnce({ count: 2, undo: ['z'], failed: null });
  await press('Delete');
  await press('Delete 2 payments');
  expect(mockServices.deleteMany).toHaveBeenLastCalledWith(['2', '3'], null);
});

test('it is not known: it says so, and Undo is offered', async () => {
  await chooseAll();
  mockServices.deleteMany.mockResolvedValueOnce({ count: 0, undo: ['x', 'y', 'z'], failed: { ids: ['1', '2', '3'], left: 3, unsure: 3 } });
  await press('Delete');
  await press('Delete 3 payments');
  expect(await screen.findByText("The server didn't answer, so 3 payments may be deleted already. You can try again, or undo it.")).toBeTruthy();
  expect(currentUndo()?.words?.done).toBe('3 payments may be deleted');
  expect(screen.getByText('3 selected')).toBeTruthy();
});

test('only the payees were reached: there is nothing to offer, but trying again knows of them', async () => {
  await chooseAll();
  const payees = { count: 0, undo: { payees: ['p'] }, failed: { ids: ['1', '2', '3'], left: 3, unsure: 0 } };
  mockServices.changeCategory.mockResolvedValueOnce(payees).mockResolvedValueOnce({ count: 3, undo: { payees: ['p'] }, failed: null });
  await press('Category');
  await press('Pick food');
  expect(await screen.findByText('Nothing was changed. You can try again.')).toBeTruthy();
  expect(currentUndo()).toBeNull();
  await press('Category');
  await press('Pick food');
  expect(mockServices.changeCategory).toHaveBeenLastCalledWith(['1', '2', '3'], 'food', payees);
});
