import { doneText, keptLines, manyWords, partlyDone, totalsText, undoneText } from '../../../src/features/many/words';

test('what was done, and undone', () => {
  expect(manyWords('delete', 12)).toEqual({ done: '12 payments deleted', back: '12 payments brought back.', failed: "The payments couldn't be brought back." });
  expect(manyWords('category', 12)).toEqual({ done: '12 payments changed', back: '12 payments changed back.', failed: "The payments couldn't be changed back." });
  expect(manyWords('delete', 1)).toEqual({ done: '1 payment deleted', back: '1 payment brought back.', failed: "The payment couldn't be brought back." });
  expect(doneText('delete', 1_200)).toBe('1,200 payments deleted');
});

test('an undo says how many can not come back, and why', () => {
  expect(undoneText('delete', { back: 3, cant: [] })).toBeUndefined();
  expect(undoneText('delete', { back: 10, cant: [{ why: 'Card is closed now.', count: 2 }] })).toBe("10 payments are back. 2 can't be: Card is closed now.");
  expect(undoneText('delete', { back: 0, cant: [{ why: 'Card is closed now.', count: 2 }, { why: 'their category Rent was deleted.', count: 1 }] })).toBe(
    "None are back. 2 can't be: Card is closed now. 1 can't be: their category Rent was deleted.",
  );
  expect(undoneText('category', { back: 1, cant: [{ why: 'deleted meanwhile.', count: 4 }] })).toBe('1 payment is as it was. 4 stay as they are: deleted meanwhile.');
});

test('a part on the web', () => {
  expect(partlyDone('delete', 200, 225)).toBe("200 payments were deleted. The server didn't confirm the other 225: they are still selected.");
  expect(partlyDone('category', 1, 1)).toBe("1 payment was changed. The server didn't confirm the other one: it is still selected.");
  expect(partlyDone('category', 0, 3)).toBe("The server didn't confirm the change. Nothing is lost: you can try again.");
  expect(partlyDone('delete', 0, 3)).toBe("The server didn't confirm the deletion. Nothing is lost: you can try again.");
});

test('what is left alone, and why', () => {
  expect(keptLines('delete', { reconciled: 2, automatic: 1 })).toEqual(['2 reconciled payments stay: open one to delete it.', '1 automatic adjustment stays.']);
  expect(keptLines('delete', { reconciled: 1 })).toEqual(['1 reconciled payment stays: open it to delete it.']);
  expect(keptLines('category', { transfer: 1, split: 2, loan: 1, automatic: 3, empty: 1 })).toEqual([
    '1 transfer stays: it has no category.',
    '2 split payments stay: each part has its own category.',
    '1 loan stays: its category is a person.',
    '3 automatic adjustments stay.',
    '1 payment without an amount stays.',
  ]);
});

test('totals in each currency, with the minus of the app', () => {
  expect(totalsText([{ currency: 'IQD', amount: -131_500 }, { currency: 'USD', amount: 12_50 }])).toBe('IQD \u2212131,500 and USD 12.50');
  expect(totalsText([{ currency: 'IQD', amount: 1 }, { currency: 'USD', amount: 1 }, { currency: 'EUR', amount: 0 }])).toBe('IQD 1, USD 0.01 and EUR 0.00');
});
