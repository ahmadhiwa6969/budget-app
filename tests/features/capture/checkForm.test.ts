// Every message, name and account in this file is invented. None of them shows how a real payment app writes.
import { readMessage } from '../../../src/domain/capture/decide';
import type { CaptureContext, CaptureItem, CaptureRule } from '../../../src/domain/capture/types';
import type { Payee, ScheduledTransaction, Transaction } from '../../../src/domain/types';
import { acct, base, cat, tx } from '../../support/reportFixtures';
import { DATE, item, MINUTE, NOW, paid, PAID_SHAPE, POSTED, rule, SENT, SENT_SHAPE } from '../../support/capture';

jest.mock('../../../src/platform/notificationCapture', () => ({ captureAvailable: true }));

import { amountChoices, checkDraft, type Draft, startDraft, typedAmount } from '../../../src/features/capture/checkForm';
import { checkReasons, noticeText } from '../../../src/features/capture/labels';

beforeAll(() => void jest.useFakeTimers({ now: NOW }));
afterAll(() => void jest.useRealTimers());

const payee = (id: string, name: string, o: Partial<Payee> = {}): Payee => ({ ...base, id, name, defaultCategoryId: null, ...o });
const row = (o: Partial<Transaction> = {}): Transaction => ({ ...tx({ id: 'x1', account: 'Card', cat: null, date: DATE, iqd: -25_000 }), ...o });
const bill = (o: Partial<ScheduledTransaction> = {}): ScheduledTransaction => ({
  ...base, id: 's1', accountId: 'Card', transferAccountId: null, categoryId: null, payeeId: null, name: 'Gym', amount: -25_000,
  rule: { freq: 'month', every: 1 }, anchorDay: 23, startDate: '2026-11-23', endDate: null, maxCount: null, enteredCount: 1,
  nextDate: '2026-12-23', remind: true, ...o,
});
const ctxOf = (o: Partial<CaptureContext> = {}): CaptureContext => ({
  apps: [
    { pkg: 'fib', label: 'FIB', iqdAccountId: 'Card', usdAccountId: 'Dollars' },
    { pkg: 'fast', label: 'FastPay', iqdAccountId: 'Wallet', usdAccountId: null },
  ],
  rules: [], damagedRules: [], names: [], items: [], transactions: [], schedules: [],
  accounts: [
    acct('Card', 'card', 'IQD'), acct('Wallet', 'wallet', 'IQD'), acct('Cash', 'cash', 'IQD'), acct('Dollars', 'wallet', 'USD'),
    acct('Loan', 'liability', 'IQD'), { ...acct('Old', 'cash', 'IQD'), closed: true },
  ],
  payees: [payee('p1', 'Hiwa Market', { defaultCategoryId: 'groc' })],
  categories: [cat('groc', 'g', 1), cat('rta', 'g', 4, { systemKey: 'rta' })],
  ...o,
});
const check = (o: Partial<CaptureItem> = {}) => item({ status: 'check', reason: 'new_message', signedAmount: -25_000, currency: 'IQD', ...o });
const start = (i: CaptureItem, ctx: CaptureContext, o: Partial<Draft> = {}) => ({ ...startDraft(i, ctx), ...o });
const view = (o: Partial<Draft> = {}, ctx: Partial<CaptureContext> = {}, i: Partial<CaptureItem> = {}) => {
  const c = ctxOf(ctx);
  return checkDraft(check(i), start(check(i), c, o), c);
};
const labels = (text: string) => amountChoices(text, ctxOf()).map((a) => `${a.currency} ${a.minor} ${a.reading} #${a.index}`);

describe('what is filled in at the start', () => {
  test('all that the message says: Save needs no other tap', () => {
    const v = view();
    expect(v.form).toEqual({
      action: 'spent', amountIndex: 0, reading: 'plain', amount: 25_000, name: { from: 6, to: 7 }, payeeName: 'Hiwa Market',
      accountId: 'Card', otherAccountId: null, categoryId: 'groc', date: DATE,
    });
  });

  test('a new name becomes the payee as written; a taught one the payee it stands for', () => {
    expect(view({}, {}, { text: paid('Zagros') }).form).toMatchObject({ payeeName: 'Zagros', categoryId: null });
    const names = [{ key: 'hw mkt', payeeId: 'p1' }];
    expect(view({}, { names }, { text: paid('HW MKT') }).form).toMatchObject({ payeeName: 'Hiwa Market', categoryId: 'groc' });
  });

  test('a certain amount is chosen also when the direction is not known', () => {
    const text = 'IQD 25,000 Hiwa Market';
    const ctx = ctxOf();
    expect(startDraft(check({ text, signedAmount: null }), ctx)).toMatchObject({ action: null, amount: { minor: 25_000, currency: 'IQD', index: 0 } });
    expect(view({}, {}, { text }).form).toBeNull();
  });

  test('an uncertain amount is not, until its reading was taught', () => {
    const text = paid('Hiwa Market', '25.000');
    expect(startDraft(check({ text }), ctxOf()).amount).toBeNull();
    const taught = ctxOf({ rules: [rule({ reading: 'thousands' })] });
    expect(startDraft(check({ text }), taught).amount).toEqual({ minor: 25_000, currency: 'IQD', index: 0, reading: 'thousands' });
  });

  test('a move that was taught brings its other account', () => {
    const rules: CaptureRule[] = [rule({ shape: SENT_SHAPE, action: 'move_out', otherAccountId: 'Wallet' })];
    expect(view({}, { rules }, { text: SENT }).form).toMatchObject({ action: 'move_out', accountId: 'Card', otherAccountId: 'Wallet', name: null, payeeName: '' });
  });
});

describe('the amounts to choose from', () => {
  test('every reading of every amount', () => {
    expect(labels('You paid IQD 25.000 at Hiwa')).toEqual(['IQD 25000 thousands #0', 'IQD 25 decimals #0']);
    expect(labels('Paid IQD 5,000. Balance USD 1,250.50')).toEqual(['IQD 5000 plain #0', 'USD 125050 plain #1']);
    expect(labels('Paid IQD 5,000. Balance IQD 5,000')).toEqual(['IQD 5000 plain #0']);
  });

  test('without a currency, one for each currency that has an account', () => {
    expect(labels('Paid 25,000 at Hiwa')).toEqual(['IQD 25000 plain #0', 'USD 2500000 plain #0']);
    const accounts = ctxOf().accounts.filter((a) => a.currency === 'IQD');
    expect(amountChoices('Paid 25,000 at Hiwa', ctxOf({ accounts })).map((a) => a.currency)).toEqual(['IQD']);
  });

  test('an amount that no reading gets right is not offered, but can be typed and is taught', () => {
    const text = 'دفع IQD 25 ألف إلى Hiwa';
    expect(labels(text)).toEqual([]);
    const amount = typedAmount(text, [], 25_000, 'IQD');
    expect(amount).toMatchObject({ minor: 25_000, currency: 'IQD', index: 0 });
    const v = view({ action: 'spent', amount }, {}, { text });
    expect(v.form).toMatchObject({ amount: 25_000, accountId: 'Card' });
    expect(v.nextTime).toBe('Next time, Budget will fill this in and ask you.');
  });

  test('typing an amount that is offered chooses it; any other teaches nothing', () => {
    const text = paid('Hiwa Market', '25.000');
    const choices = amountChoices(text, ctxOf());
    expect(typedAmount(text, choices, 25, 'IQD')).toEqual(choices[1]);
    const v = view({ amount: typedAmount(text, choices, 30_000, 'IQD') }, {}, { text });
    expect(v.form).toMatchObject({ amount: 30_000 });
    expect(v.nextTime).toBeNull();
  });
});

describe('accounts follow the currency', () => {
  test('dollars go to the dollar account, and only dollar accounts are offered', () => {
    const v = view({}, {}, { text: 'You paid USD 12.50 at Hiwa Market' });
    expect(v.accounts.map((a) => a.id)).toEqual(['Dollars']);
    expect(v.form).toMatchObject({ amount: 1_250, accountId: 'Dollars' });
  });

  test('an account that was picked for another currency no longer counts', () => {
    const text = 'Paid 25,000 at Hiwa';
    const [, dollars] = amountChoices(text, ctxOf());
    expect(view({ amount: dollars, accountId: 'Cash' }, {}, { text }).account?.id).toBe('Dollars');
  });

  test('closed and off-budget accounts are never offered; the other account is not the account itself', () => {
    const v = view({ action: 'move_out' });
    expect(v.accounts.map((a) => a.id)).toEqual(['Card', 'Wallet', 'Cash']);
    expect(v.others.map((a) => a.id)).toEqual(['Wallet', 'Cash']);
    expect(v.form).toBeNull();
    expect(view({ action: 'move_out', otherAccountId: 'Card' }).form).toBeNull();
    expect(view({ action: 'move_out', otherAccountId: 'Wallet' }).form).toMatchObject({ otherAccountId: 'Wallet', categoryId: null, name: null });
  });

  test('without an account for the app Save waits for one', () => {
    const apps = [{ pkg: 'fib', label: 'FIB', iqdAccountId: null, usdAccountId: null }];
    expect(view({}, { apps }).form).toBeNull();
    expect(view({ accountId: 'Cash' }, { apps }).form).toMatchObject({ accountId: 'Cash' });
  });
});

describe('the category', () => {
  test('follows the payee until one is picked; Money in starts empty', () => {
    expect(view({ payee: 'hiwa market ' }).form?.categoryId).toBe('groc');
    expect(view({ payee: 'Someone' }).form?.categoryId).toBeNull();
    expect(view({ payee: 'Someone', categoryId: 'groc' }).form?.categoryId).toBe('groc');
    expect(view({ action: 'money_in' }).form?.categoryId).toBeNull();
    expect(view({ action: 'refund' }).form?.categoryId).toBe('groc');
  });
});

describe('what may already stand for the payment', () => {
  const answer = (o: Partial<Draft>, ctx: Partial<CaptureContext>, i: Partial<CaptureItem> = {}) => view(o, ctx, i).notice?.answer;

  test('follows the values in the form', () => {
    const transactions = [row()];
    expect(answer({}, { transactions })).toEqual({ kind: 'same', transactionId: 'x1' });
    expect(answer({ accountId: 'Cash' }, { transactions })).toBeUndefined();
    expect(answer({ action: 'refund' }, { transactions })).toBeUndefined();
    expect(answer({ amount: null }, { transactions })).toBeUndefined();
    expect(answer({ action: 'ignore' }, { transactions })).toBeUndefined();
  });

  test('another message of the app: linked to its row when it has one', () => {
    const items = [check({ id: 'i0', postedAt: POSTED - MINUTE })];
    expect(answer({}, { items })).toEqual({ kind: 'same', transactionId: null });
    const entered = [item({ id: 'i0', postedAt: POSTED - MINUTE, status: 'entered', transactionId: 'i0', signedAmount: -25_000, currency: 'IQD' })];
    expect(answer({}, { items: entered, transactions: [row({ id: 'i0' })] })).toEqual({ kind: 'same', transactionId: 'i0' });
    expect(answer({}, { items: entered })).toEqual({ kind: 'same', transactionId: null });
  });

  test('a bill can be answered only in this account, and only when that is an account of the app', () => {
    expect(answer({}, { schedules: [bill()] })).toEqual({ kind: 'bill', scheduleId: 's1', dueDate: '2026-12-23' });
    const move = { action: 'move_out', otherAccountId: 'Wallet' } as const;
    const v = view(move, { schedules: [bill({ accountId: 'Wallet', amount: 25_000 })] });
    expect(v.notice).toMatchObject({ similar: { kind: 'schedule' }, answer: null });
    expect(answer(move, { schedules: [bill({ transferAccountId: 'Wallet' })] })).toMatchObject({ kind: 'bill' });
    expect(answer({ accountId: 'Cash' }, { schedules: [bill({ accountId: 'Cash' })] })).toBeNull();
  });

  describe('the other half of a move', () => {
    const theirs = (o: Partial<Transaction> = {}) => row({ id: 'f1', accountId: 'Wallet', amount: 25_000, amountIqd: 25_000, ...o });
    const items = [item({ id: 'f1', pkg: 'fast', postedAt: POSTED - MINUTE, status: 'entered', transactionId: 'f1', signedAmount: 25_000, currency: 'IQD' })];

    test('is offered as a move', () => {
      expect(answer({}, { items, transactions: [theirs()] })).toEqual({ kind: 'move', transactionId: 'f1' });
    });

    test.each<[string, Partial<Draft>, Partial<Transaction>, Partial<CaptureItem>]>([
      ['a reconciled row', {}, { cleared: 'reconciled' }, {}],
      ['another account than the one of the app', { accountId: 'Cash' }, {}, {}],
      ['an amount that is not the one of the message', {}, {}, { signedAmount: -1_000 }],
    ])('is not offered for %s, which would be refused', (_, draft, tx1, i) => {
      expect(view(draft, { items, transactions: [theirs(tx1)] }, i).notice).toMatchObject({ similar: { kind: 'other_side' }, answer: null });
    });

    test('a split there is only half of this move, so it is not "the same payment"', () => {
      const v = view({ action: 'move_out', otherAccountId: 'Wallet' }, { transactions: [theirs({ kind: 'split' })] });
      expect(v.notice).toMatchObject({ similar: { kind: 'transaction', transactionId: 'f1' }, answer: null });
    });
  });

  test('its words', () => {
    const ctx = ctxOf({ schedules: [bill()] });
    expect(noticeText({ kind: 'transaction', transactionId: 'x' }, ctx)).toBe('You may have entered this already');
    expect(noticeText({ kind: 'item', itemId: 'x' }, ctx)).toBe('Same amount a few minutes earlier');
    expect(noticeText({ kind: 'other_side', transactionId: 'x' }, ctx)).toBe('This may be the other side of a move');
    expect(noticeText({ kind: 'schedule', scheduleId: 's1' }, ctx)).toBe('This looks like Gym, due 23 Dec 2026');
  });
});

describe('what Budget will do next time', () => {
  const next = (o: Partial<Draft> = {}, i: Partial<CaptureItem> = {}) => view(o, {}, i).nextTime;
  const ENTER = 'Next time, Budget will enter messages like this for you to approve.';
  const ASK = 'Next time, Budget will fill this in and ask you.';

  test('is said only when it is so', () => {
    expect(next()).toBe(ENTER);
    expect(next({ action: 'move_out', otherAccountId: 'Wallet' })).toBe(ENTER);
    expect(next({ action: 'money_in' })).toBe(ASK);
    expect(next({ action: 'refund' })).toBe(ASK);
    expect(next({ action: 'ignore', amount: null })).toBe('Budget will ignore messages like this from now on.');
    // These ask every time: a name without a payee, and words such as "declined".
    expect(next({ payee: '' })).toBe(ASK);
    expect(next({}, { text: 'Declined: you paid IQD 25,000 at Hiwa Market' })).toBe(ASK);
  });
});

describe('why a message asks', () => {
  const why = (i: Partial<CaptureItem>, ctx: Partial<CaptureContext> = {}) => {
    const c = ctxOf(ctx);
    return checkReasons(check(i), readMessage(check(i), c), c);
  };

  test('the words of each reason', () => {
    expect(why({})).toEqual(['New kind of message']);
    expect(why({ reason: 'stop_word', text: 'Declined IQD 5,000' })).toEqual(['May not have gone through']);
    expect(why({ reason: 'amount' })).toEqual(['Check the amount']);
    expect(why({ reason: 'money_in' })).toEqual(['Money coming in']);
    expect(why({ reason: 'failed', detail: 'No rate.' })).toEqual(["Couldn't be saved: No rate."]);
    expect(why({ status: 'waiting', reason: null })).toEqual(['Budget has not looked at this yet']);
    expect(why({ reason: null })).toEqual([]);
  });

  test('a message that may not have gone through says so whatever else is asked', () => {
    expect(why({ text: 'Declined: IQD 25,000 at Hiwa Market' })).toEqual(['New kind of message', 'May not have gone through']);
  });

  test('a new name is named, when there is one', () => {
    expect(why({ reason: 'new_name', text: paid('Zagros') }, { rules: [rule()] })).toEqual(['First time from Zagros']);
    expect(why({ reason: 'new_name' }, { rules: [rule({ shape: PAID_SHAPE.replace('{name}', 'hiwa market'), payeeId: 'gone' })] })).toEqual([
      'First time from this shop or person',
    ]);
  });

  test('an account that is missing: its own, or the other one of a move', () => {
    const apps = [{ pkg: 'fib', label: 'FIB', iqdAccountId: 'Old', usdAccountId: null }];
    expect(why({ reason: 'no_account' }, { apps })).toEqual(['No account for IQD']);
    const rules = [rule({ shape: SENT_SHAPE, action: 'move_out', otherAccountId: 'Old' })];
    expect(why({ reason: 'no_account', text: SENT }, { rules })).toEqual(['Choose the other account']);
  });

  test('what it was held for is looked up again', () => {
    expect(why({ reason: 'already_entered' }, { transactions: [row()] })).toEqual(['You may have entered this already']);
    expect(why({ reason: 'already_entered' })).toEqual([]);
    expect(why({ reason: 'scheduled' }, { schedules: [bill()] })).toEqual(['This looks like Gym, due 23 Dec 2026']);
  });
});
