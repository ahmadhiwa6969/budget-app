// The web, where a part of the requests can fail: the bar with services that do so.
import React, { useMemo, useState } from 'react';
import { act, fireEvent, render, screen } from '@testing-library/react-native';
import type { Transaction } from '../../../src/domain/types';

const mockServices = { deleteMany: jest.fn(), undoDeletions: jest.fn(async () => ({ back: 1, cant: [] })) };
jest.mock('../../../src/features/data', () => ({ useServices: () => mockServices, useBudgetOrRetry: () => ({ view: null }) }));
jest.mock('../../../src/features/shared/useRows', () => ({ useRows: () => [] }));
jest.mock('../../../src/ui/painted', () => ({ painted: async () => {} }));

import { ManyBar } from '../../../src/features/many/ManyBar';
import { SelectButton, SelectionHeader } from '../../../src/features/many/SelectionHeader';
import { useSelection } from '../../../src/features/many/useSelection';
import { currentUndo, endUndo } from '../../../src/features/undo/undoOffer';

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

test('a part that failed: it says how many are done, those left stay chosen, and what is done can be undone', async () => {
  await render(<List />);
  await press('Select');
  await press('Select all');
  mockServices.deleteMany.mockImplementationOnce(async () => {
    setRows([row('2'), row('3')]);
    return { count: 1, undo: ['x'], failed: { error: new Error('offline'), ids: ['2', '3'] } };
  });
  await press('Delete');
  await press('Delete 3 payments');
  expect(await screen.findByText("1 payment was deleted. The server didn't confirm the other 2: they are still selected.")).toBeTruthy();
  expect(screen.getByText('2 selected')).toBeTruthy();
  expect(currentUndo()?.words?.done).toBe('1 payment deleted');
  mockServices.deleteMany.mockResolvedValueOnce({ count: 2, undo: ['y'], failed: null });
  await press('Delete');
  expect(screen.queryByText(/server didn't/)).toBeNull();
  await press('Delete 2 payments');
  expect(mockServices.deleteMany).toHaveBeenLastCalledWith(['2', '3']);
  expect(await screen.findByRole('button', { name: 'Select' })).toBeTruthy();
});
