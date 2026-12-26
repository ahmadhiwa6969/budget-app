// The bar, when the action fails, and when on the web nobody answers.
import React, { useMemo, useState } from 'react';
import { act, fireEvent, render, screen } from '@testing-library/react-native';
import type { Transaction } from '../../../src/domain/types';

const mockServices = { deleteMany: jest.fn(), changeCategory: jest.fn(), undoDeletions: jest.fn(async () => ({ back: 3, cant: [] })), undoCategoryChange: jest.fn(async () => ({ back: 3, cant: [] })) };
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
import { Unanswered } from '../../../src/data/repository';
import { currentUndo, endUndo, takeUndo } from '../../../src/features/undo/undoOffer';

const row = (id: string) => ({ id, accountId: 'a', amount: -5, kind: 'normal', cleared: 'uncleared', approved: true, transferPeerId: null, categoryId: null }) as Transaction;
function List() {
  const [transactions] = useState(() => ['1', '2', '3'].map(row));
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
const act3 = async (name: 'Delete' | 'Category') => {
  await press(name);
  await press(name === 'Delete' ? 'Delete 3 payments' : 'Pick food');
};

test.each(['Delete', 'Category'] as const)('%s fails: nothing is done, nothing is offered, and all stay chosen to try again', async (name) => {
  await chooseAll();
  const service = name === 'Delete' ? mockServices.deleteMany : mockServices.changeCategory;
  service.mockRejectedValueOnce(new Error('value "secret" is wrong'));
  await act3(name);
  expect(await screen.findByText(`Nothing was ${name === 'Delete' ? 'deleted' : 'changed'}. Please try again.`)).toBeTruthy();
  expect([screen.queryByText('3 selected') !== null, currentUndo()]).toEqual([true, null]);
  service.mockResolvedValueOnce(name === 'Delete' ? ['x', 'y', 'z'] : { rows: ['x', 'y', 'z'] });
  await act3(name);
  expect(await screen.findByRole('button', { name: 'Select' })).toBeTruthy();
  expect(currentUndo()?.words?.done).toBe(name === 'Delete' ? '3 payments deleted' : '3 payments changed');
});

test.each(['Delete', 'Category'] as const)('%s without an answer: it says that it may be done, and Undo finds that out first', async (name) => {
  await chooseAll();
  const isDelete = name === 'Delete';
  const result = isDelete ? ['x', 'y', 'z'] : { rows: ['x', 'y', 'z'] };
  const settle = jest.fn().mockRejectedValueOnce(new Error('offline')).mockResolvedValueOnce('done');
  (isDelete ? mockServices.deleteMany : mockServices.changeCategory).mockRejectedValueOnce(new Unanswered(result, [], settle));
  await act3(name);
  expect(await screen.findByRole('button', { name: 'Select' })).toBeTruthy();
  expect(currentUndo()?.words?.done).toBe(`3 payments may be ${isDelete ? 'deleted' : 'changed'}`);
  const undo = isDelete ? mockServices.undoDeletions : mockServices.undoCategoryChange;
  await act(async () => void (await takeUndo()));
  expect(currentUndo()?.state).toBe('failed');
  expect(undo).not.toHaveBeenCalled();
  await act(async () => void (await takeUndo()));
  expect(undo).toHaveBeenCalledWith(result);
  expect(currentUndo()).toBeNull();
});
