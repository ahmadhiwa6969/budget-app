import { conflictWords } from '../../../src/features/receipts/words';

const from = { oldAccount: 'a@b.c' };
test.each([
  [{ ...from, hasChanges: true, photos: 0 }, "This phone has changes from a@b.c that haven't synced.", 'Sign in as that account to sync them, or erase them.'],
  [{ ...from, hasChanges: true, photos: 2 }, "This phone has changes from a@b.c that haven't synced.", '2 photos of receipts are among them. Sign in as that account to sync them, or erase them.'],
  [{ ...from, hasChanges: true, photos: null }, "This phone has changes from a@b.c that haven't synced.", 'Photos of receipts may be among them. Sign in as that account to sync them, or erase them.'],
  [{ ...from, hasChanges: false, photos: 1 }, "This phone has 1 photo of a receipt from a@b.c that isn't uploaded.", 'Sign in as that account to upload it, or erase it.'],
  [{ ...from, hasChanges: false, photos: 3 }, "This phone has 3 photos of receipts from a@b.c that aren't uploaded.", 'Sign in as that account to upload them, or erase them.'],
  [{ ...from, hasChanges: false, photos: null }, "This phone may have photos of receipts from a@b.c that aren't uploaded.", 'Sign in as that account to upload them, or erase everything from that account.'],
])('the question at an account switch %#', (conflict, title, body) => {
  expect(conflictWords(conflict)).toEqual({ title, body });
});
