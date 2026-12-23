// Every message, name and account in this file is invented. None of them shows how a real payment app writes.
import { readMessage } from '../../../src/domain/capture/decide';
import type { CaptureContext, CaptureItem, CaptureRule } from '../../../src/domain/capture/types';
import type { Payee, ScheduledTransaction, Transaction } from '../../../src/domain/types';
import { acct, base, cat, tx } from '../../support/reportFixtures';
import { DATE, item, MINUTE, NOW, paid, PAID_SHAPE, POSTED, rule, SENT, SENT_SHAPE } from '../../support/capture';

jest.mock('../../../src/platform/notificationCapture', () => ({ captureAvailable: true }));

import { amountChoices, checkDraft, type Draft, startDraft, typedAmount } from '../../../src/features/capture/checkForm';
import { teachesWording } from '../../../src/features/capture/actions';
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

  test('a message that may not have gone through has no action chosen, also when its wording was taught', () => {
    for (const text of ['Declined: you paid IQD 25,000 at Hiwa', 'Payment of IQD 25,000 failed', 'You paid IQD 25,000 at Hiwa. Pending', 'لم يتم دفع 25,000 د.ع الى Hiwa']) {
      const v = view({}, {}, { text });
      expect([text, v.form]).toEqual([text, null]);
      expect(startDraft(check({ text }), ctxOf())).toMatchObject({ action: null, amount: { minor: 25_000 } });
    }
    const rules = [rule({ shape: 'declined you paid {IQD} at {name}' })];
    expect(startDraft(check({ text: 'Declined, you paid IQD 25,000 at Hiwa' }), ctxOf({ rules })).action).toBeNull();
  });

  test('a guessed name is taught only for the payee that it stands for, unless it was tapped', () => {
    const name = { from: 6, to: 7 };
    expect(view().form).toMatchObject({ name });
    expect(view({ payee: ' hiwa market ', isPayeeTyped: true }).form).toMatchObject({ name });
    expect(view({ payee: 'Carrefour', isPayeeTyped: true })).toMatchObject({ name: null, form: { name: null, payeeName: 'Carrefour' } });
    expect(view({ payee: 'Carrefour', isPayeeTyped: true, isNameTapped: true })).toMatchObject({ name, form: { name } });
    // The place of a name that was taught before is no guess.
    expect(view({ payee: 'Carrefour', isPayeeTyped: true }, { rules: [rule()] }).form).toMatchObject({ name });
  });

  test('a move that was taught brings its other account', () => {
    const rules: CaptureRule[] = [rule({ shape: SENT_SHAPE, action: 'move_out', otherAccountId: 'Wallet' })];
    expect(view({}, { rules }, { text: SENT }).form).toMatchObject({ action: 'move_out', accountId: 'Card', otherAccountId: 'Wallet', name: null, payeeName: '' });
  });
});

const AGAIN = 'Next time, Budget will ask about messages like this again.';

describe('the amounts to choose from', () => {
  test('every reading of every amount', () => {
    expect(labels('You paid IQD 25.000 at Hiwa')).toEqual(['IQD 25000 thousands #0', 'IQD 25 decimals #0']);
    expect(labels('Paid IQD 5,000. Balance USD 1,250.50')).toEqual(['IQD 5000 plain #0', 'USD 125050 plain #1']);
    expect(amountChoices('Paid IQD 5,000. Balance IQD 5,000', ctxOf())).toEqual([{ currency: 'IQD', minor: 5_000, reading: 'plain', index: -1 }]);
  });

  test('without a currency, one for each currency that has an account', () => {
    expect(labels('Paid 25,000 at Hiwa')).toEqual(['IQD 25000 plain #0', 'USD 2500000 plain #0']);
    const accounts = ctxOf().accounts.filter((a) => a.currency === 'IQD');
    expect(amountChoices('Paid 25,000 at Hiwa', ctxOf({ accounts })).map((a) => a.currency)).toEqual(['IQD']);
  });

  test('an amount that no reading gets right is not offered; it can be typed, and is not taught', () => {
    const text = 'دفع IQD 25 ألف إلى Hiwa';
    expect(labels(text)).toEqual([]);
    const amount = typedAmount(text, [], null, null, 25_000, 'IQD');
    expect(amount).toMatchObject({ minor: 25_000, currency: 'IQD', index: -1 });
    const v = view({ action: 'spent', amount }, {}, { text });
    expect(v.form).toMatchObject({ amount: 25_000, accountId: 'Card' });
    expect(v.nextTime).toBe(AGAIN);
  });

  test('typing an amount that is offered chooses it; any other teaches nothing', () => {
    const text = paid('Hiwa Market', '25.000');
    const choices = amountChoices(text, ctxOf());
    expect(typedAmount(text, choices, null, null, 25, 'IQD')).toEqual(choices[1]);
    const v = view({ amount: typedAmount(text, choices, null, null, 30_000, 'IQD') }, {}, { text });
    expect(v.form).toMatchObject({ amount: 30_000 });
    expect(v.nextTime).toBe(AGAIN);
  });
});

describe('the same amount in several places', () => {
  /** What the form has after these taps, and the place that it teaches. */
  const at = (text: string, tap: 'none' | 'chip' | 'done') => {
    const c = ctxOf();
    const i = check({ text });
    const d = startDraft(i, c);
    const settled = readMessage(i, c).prefill.amountIndex;
    const choices = amountChoices(text, c);
    const twice = choices.find((x) => x.minor === 25_000)!;
    const amount = tap === 'none' ? d.amount : tap === 'chip' ? twice : typedAmount(text, choices, d.amount, settled, 25_000, 'IQD');
    const v = checkDraft(i, { ...d, action: 'spent', amount }, c);
    return { index: v.form?.amountIndex, nextTime: v.nextTime, choices: choices.length, teaches: v.form !== null && teachesWording(text, v.form, 'IQD') };
  };

  test.each(['none', 'chip', 'done'] as const)('nothing is taught, also when the message says which one is a balance (%s)', (tap) => {
    // "Paid from balance IQD 25,000. Remaining IQD 25,000" looks as clear, and points at the wrong one.
    expect(at('Balance IQD 25,000 after you paid IQD 25,000 at Hiwa Market', tap)).toMatchObject({ choices: 1, teaches: false, nextTime: AGAIN });
  });

  test.each(['chip', 'done'] as const)('where the message does not say which one is the payment, nothing is taught (%s)', (tap) => {
    for (const text of ['Paid IQD 25,000 at Hiwa Market. Total IQD 25,000', 'Paid IQD 25,000 at Hiwa. Fee IQD 25,000', 'Paid IQD 25,000. Total IQD 27,000. Balance IQD 25,000'])
      expect(at(text, tap)).toMatchObject({ index: -1, teaches: false, nextTime: AGAIN });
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

test('an account that was picked and closed meanwhile is not replaced by another', () => {
  const accounts = ctxOf().accounts.map((a) => (a.id === 'Cash' ? { ...a, closed: true } : a));
  const v = view({ accountId: 'Cash' }, { accounts });
  expect(v.account).toBeNull();
  expect(v.form).toBeNull();
  expect(view({ accountId: 'gone' }).form).toBeNull();
});

describe('the category', () => {
  test('that was deleted meanwhile is not saved', () => {
    expect(view({ categoryId: 'gone' }).form?.categoryId).toBeNull();
    const categories = [cat('fun', 'g', 1, { deleted: true })];
    expect(view({ categoryId: 'fun' }, { categories }).form?.categoryId).toBeNull();
  });

  test('follows the payee until one is picked; Money in starts empty', () => {
    expect(view({ payee: 'hiwa market ' }).form?.categoryId).toBe('groc');
    expect(view({ payee: 'Someone' }).form?.categoryId).toBeNull();
    expect(view({ payee: 'Someone', categoryId: 'groc' }).form?.categoryId).toBe('groc');
    expect(view({ action: 'money_in' }).form?.categoryId).toBeNull();
    expect(view({ action: 'refund' }).form?.categoryId).toBe('groc');
  });
});

describe('what may already stand for the payment', () => {
  const answer = (o: Partial<Draft>, ctx: Partial<CaptureContext>, i: Partial<CaptureItem> = {}) => view(o, ctx, i).notices[0]?.answer;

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
    expect(v.notices).toMatchObject([{ similar: { kind: 'schedule' }, answer: null, hint: 'If it is this bill, save this and skip the bill in Coming up.' }]);
    expect(answer(move, { schedules: [bill({ transferAccountId: 'Wallet' })] })).toMatchObject({ kind: 'bill' });
    expect(answer({ accountId: 'Cash' }, { schedules: [bill({ accountId: 'Cash' })] })).toBeNull();
  });

  describe('the other half of a move', () => {
    const SAME_MONEY = 'It is already in Wallet. If this is the same money, choose Spent and save, so that it is not counted there twice.';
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
      expect(view(draft, { items, transactions: [theirs(tx1)] }, i).notices).toMatchObject([
        { similar: { kind: 'other_side' }, answer: null, hint: SAME_MONEY },
      ]);
    });

    test('a split there is only half of this move, so it is not "the same payment"', () => {
      const v = view({ action: 'move_out', otherAccountId: 'Wallet' }, { transactions: [theirs({ kind: 'split' })] });
      expect(v.notices).toMatchObject([{ similar: { kind: 'transaction', transactionId: 'f1' }, answer: null, hint: SAME_MONEY }]);
    });
  });

  test('every match that says something to do is shown, at most three; another hides none', () => {
    const kinds = (o: Partial<Draft>, ctx: Partial<CaptureContext>) => view(o, ctx).notices.map((n) => n.answer?.kind ?? `no ${n.similar.kind}`);
    const theirs = row({ id: 'w', accountId: 'Wallet', amount: 25_000, amountIqd: 25_000 });
    const wallet = item({ id: 'w', pkg: 'fast', postedAt: POSTED - 20 * MINUTE, status: 'saved', transactionId: 'w', signedAmount: 25_000, currency: 'IQD' });
    const all = { items: [wallet], transactions: [theirs, row()], schedules: [bill()] };
    expect(kinds({}, all)).toEqual(['same', 'move', 'no schedule']);
    expect(kinds({}, { ...all, transactions: [{ ...theirs, cleared: 'reconciled' }, row()] })).toEqual(['same', 'no schedule']);
    expect(kinds({}, { ...all, transactions: [theirs] })).toEqual(['move', 'bill']);
    // Three rows like it do not crowd out the other answers.
    expect(kinds({}, { ...all, transactions: [...all.transactions, row({ id: 'x2' }), row({ id: 'x3' })] })).toEqual(['same', 'move', 'no schedule']);
    expect(kinds({}, { transactions: [row(), row({ id: 'x2' })] })).toEqual(['same', 'same']);
    // The nearest one is reconciled, another one is not.
    const near = { ...wallet, id: 'n', postedAt: POSTED - MINUTE, transactionId: 'n' };
    expect(view({}, { items: [wallet, near], transactions: [theirs, { ...theirs, id: 'n', cleared: 'reconciled' }] }).notices.map((n) => n.answer)).toEqual([
      { kind: 'move', transactionId: 'w' },
    ]);
  });

  test('a repeat of an entered payment is not also offered as a move, which would count it twice', () => {
    const items = [
      item({ id: 'w', pkg: 'fast', postedAt: POSTED - 20 * MINUTE, status: 'saved', transactionId: 'w', signedAmount: 25_000, currency: 'IQD' }),
      item({ id: 'c', postedAt: POSTED - 2 * MINUTE, status: 'entered', transactionId: 'c', signedAmount: -25_000, currency: 'IQD' }),
    ];
    const theirs = row({ id: 'w', accountId: 'Wallet', amount: 25_000, amountIqd: 25_000 });
    expect(view({}, { items, transactions: [theirs, row({ id: 'c' })] }).notices.map((n) => n.answer)).toEqual([{ kind: 'same', transactionId: 'c' }]);
    // Without its payment there is nothing to count twice.
    expect(view({}, { items, transactions: [theirs] }).notices.map((n) => n.answer?.kind)).toEqual(['same', 'move']);
  });

  test('a split in this account, and a scheduled transfer', () => {
    expect(answer({}, { transactions: [row({ kind: 'split' })] })).toEqual({ kind: 'same', transactionId: 'x1' });
    const legs = [
      row({ id: 'a', kind: 'transfer', transferPeerId: 'b', transferAccountId: 'Wallet', scheduleId: 's1', date: '2026-12-20' }),
      row({ id: 'b', accountId: 'Wallet', amount: 25_000, amountIqd: 25_000, kind: 'transfer', transferPeerId: 'a', transferAccountId: 'Card', scheduleId: 's1', date: '2026-12-20' }),
    ];
    expect(answer({ action: 'move_out', otherAccountId: 'Wallet' }, { transactions: legs })).toEqual({ kind: 'same', transactionId: 'a' });
    expect(answer({}, { schedules: [bill({ transferAccountId: 'Wallet' })] })).toMatchObject({ kind: 'bill' });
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
    // The next one goes to the account of the app, or asks when the app has none.
    expect(next({ accountId: 'Cash' })).toBe('Next time, Budget will enter messages like this in Card for you to approve.');
    expect(next({ accountId: 'Cash', action: 'move_out', otherAccountId: 'Card' })).toBe(ASK);
    const apps = [{ pkg: 'fib', label: 'FIB', iqdAccountId: null, usdAccountId: null }];
    expect(view({ accountId: 'Cash' }, { apps }).nextTime).toBe(ASK);
    // What was taught before stands, so nothing is said.
    const v = view({ amount: { minor: 1, currency: 'IQD', index: -1, reading: 'plain' } }, { rules: [rule()] });
    expect(v.nextTime).toBeNull();
    // These ask every time: a name without a payee, and words such as "declined".
    expect(next({ payee: '' })).toBe(ASK);
    expect(next({ action: 'spent' }, { text: 'Declined: you paid IQD 25,000 at Hiwa Market' })).toBe(ASK);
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
    // The strongest one, as in the form.
    const wallet = item({ id: 'w', pkg: 'fast', status: 'saved', transactionId: 'w' });
    const theirs = row({ id: 'w', accountId: 'Wallet', amount: 25_000, amountIqd: 25_000 });
    expect(why({ reason: 'other_side' }, { items: [wallet], transactions: [theirs, row()] })).toEqual(['You may have entered this already']);
    expect(why({ reason: 'other_side' }, { items: [wallet], transactions: [theirs] })).toEqual(['This may be the other side of a move']);
    expect(why({ reason: 'scheduled' }, { schedules: [bill()] })).toEqual(['This looks like Gym, due 23 Dec 2026']);
  });
});
