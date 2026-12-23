import { BackupError } from '../../../src/domain/backup';
import { RESTORE_OFFLINE } from '../../../src/features/restore/restore';
import { copiesDeleted, doneLines, failureText, notes, warnings } from '../../../src/features/restore/words';

const file = { exportedAt: new Date(2026, 11, 20, 9, 5).toISOString(), hasChecksum: true, loose: {}, leftOut: 0 };
const about = (o: { later?: number; entered?: number; file?: object } = {}) => ({ later: 0, entered: 0, ...o, file: { ...file, ...o.file } }) as never;

test('nothing to warn of', () => {
  expect(warnings(about())).toEqual([]);
  expect(notes(about())).toEqual([]);
});

test('what gets lost, what is wrong with the file, and what it cannot tell, in this order', () => {
  expect(warnings(about({ later: 1234, file: { hasChecksum: false, loose: { transactions: 2, payees: 1 } } }))).toEqual([
    '1,234 transactions in the app are newer than this backup. They will be removed.',
    "3 rows in this backup don't fit together. Check the numbers before you replace your budget.",
    "This backup was made by an older version, so Budget can't tell whether something is missing from it.",
  ]);
  expect(warnings(about({ later: 1, file: { loose: { payees: 1 } } }))).toEqual([
    '1 transaction in the app is newer than this backup. It will be removed.',
    "1 row in this backup doesn't fit together. Check the numbers before you replace your budget.",
  ]);
});

test('one and several', () => {
  expect(notes(about({ entered: 1, file: { leftOut: 1 } }))).toEqual([
    '1 scheduled payment since then will be entered for you to approve.',
    "1 setting in this backup can't be restored. Your money isn't affected.",
  ]);
  expect(notes(about({ entered: 2, file: { leftOut: 2 } }))).toEqual([
    '2 scheduled payments since then will be entered for you to approve.',
    "2 settings in this backup can't be restored. Your money isn't affected.",
  ]);
  expect(doneLines(about({ entered: 1 }), false)[1]).toBe('1 scheduled payment was entered for you to approve.');
  expect([1, 2].map(copiesDeleted)).toEqual([
    'The copy of your budget on this phone will be deleted.',
    'The 2 copies of your budget on this phone will be deleted.',
  ]);
});

test('only messages meant for the owner are shown', () => {
  expect(failureText(new BackupError('Too big.'))).toBe('Too big.');
  expect(failureText(new Error(RESTORE_OFFLINE))).toBe(RESTORE_OFFLINE);
  for (const e of [new Error('UNIQUE constraint failed: payees (Bakery)'), 'Bakery', null]) expect(failureText(e)).toBe('Something went wrong, so nothing was changed. Try again.');
});
