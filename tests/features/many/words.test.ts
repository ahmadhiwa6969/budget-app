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

test('a part on the web: what is known, and nothing else', () => {
  const said = (action: 'delete' | 'category', count: number, left: number, unsure: number) => partlyDone(action, count, { left, unsure });
  expect(said('delete', 200, 225, 0)).toBe('200 payments were deleted. The other 225 were not: they are still selected, and you can try again.');
  expect(said('category', 1, 1, 0)).toBe('1 payment was changed. The other one was not: it is still selected, and you can try again.');
  expect(said('category', 0, 3, 0)).toBe('Nothing was changed. You can try again.');
  expect(said('delete', 0, 1, 1)).toBe("The server didn't answer, so 1 payment may be deleted already. You can try again, or undo it.");
  expect(said('category', 200, 250, 200)).toBe("200 payments were changed. The server didn't answer, so another 200 may be changed already. The other 50 were not. You can try again, or undo it.");
  expect(said('delete', 200, 1, 1)).toBe("200 payments were deleted. The server didn't answer, so another one may be deleted already. You can try again, or undo it.");
});

test('the offer to undo what may be done', () => {
  expect(manyWords('delete', 0, 200)).toEqual({ done: '200 payments may be deleted', back: 'The payments are as they were.', failed: "The payments couldn't be brought back." });
  expect(manyWords('category', 200, 1)).toEqual({ done: '200 payments changed, and maybe 1 more', back: 'The payments are as they were.', failed: "The payments couldn't be changed back." });
  expect(manyWords('delete', 0, 1)).toEqual({ done: '1 payment may be deleted', back: 'The payment is as it was.', failed: "The payment couldn't be brought back." });
});

test('what is left alone, and why', () => {
  expect(keptLines('delete', { reconciled: 2, automatic: 1 })).toEqual(['2 reconciled payments stay: open one to delete it.', '1 automatic adjustment stays.']);
  expect(keptLines('delete', { reconciled: 1 })).toEqual(['1 reconciled payment stays: open it to delete it.']);
  expect(keptLines('category', { transfer: 1, debt: 1, split: 2, loan: 1, automatic: 3, empty: 1 })).toEqual([
    '1 transfer stays: it has no category.',
    '1 transfer with an “I owe” account stays: open it to choose its category.',
    '2 split payments stay: each part has its own category.',
    '1 loan stays: its category is a person.',
    '3 automatic adjustments stay.',
    '1 payment without an amount stays.',
  ]);
  expect(keptLines('category', { debt: 2 })).toEqual(['2 transfers with an “I owe” account stay: open one to choose its category.']);
});

test('totals in each currency, with the minus of the app', () => {
  expect(totalsText([{ currency: 'IQD', amount: -131_500 }, { currency: 'USD', amount: 12_50 }])).toBe('IQD \u2212131,500 and USD 12.50');
  expect(totalsText([{ currency: 'IQD', amount: 1 }, { currency: 'USD', amount: 1 }, { currency: 'EUR', amount: 0 }])).toBe('IQD 1, USD 0.01 and EUR 0.00');
});
