// Every message in this file is invented. None of them shows how a real payment app writes.
import { CAPTURE_FAILED } from '../../../src/data/captureStore';
import { decide } from '../../../src/domain/capture/decide';
import { captureTokens, nameText } from '../../../src/domain/capture/text';
import type { CaptureApp, CaptureItem } from '../../../src/domain/capture/types';
import { occurrenceId } from '../../../src/domain/schedule';
import type { Account, Payee, ScheduledTransaction, Transaction } from '../../../src/domain/types';
import {
  type CaptureSetup, captureSetup, DATE, HOUR, item, MINUTE, NOW, paid, PAID_SHAPE, POSTED, PRIVATE, RECEIVED, RECEIVED_SHAPE, rule, SENT, SENT_SHAPE,
} from '../../support/capture';

jest.mock('../../../src/platform/notificationCapture', () => ({
  captureAvailable: true,
  readCaptureQueue: jest.fn(async () => []),
  ackCaptureQueue: jest.fn(async () => {}),
  clearNativeCapture: jest.fn(async () => {}),
  captureStatus: jest.fn(async () => ({ enabled: false })),
  enableCapture: jest.fn(async () => {}),
}));

import { UndoRefused } from '../../../src/data/deletion';
import { captureStatus, clearNativeCapture, enableCapture, readCaptureQueue } from '../../../src/platform/notificationCapture';
import {
  type CaptureForm, isScheduledBill, keepBoth, removeCapture, removeDuplicate, samePayment, saveCapture, turnOffCapture, turnOnCapture, wasAMove,
} from '../../../src/features/capture/actions';
import { checkDraft, startDraft } from '../../../src/features/capture/checkForm';
import { clearCapture, stopCapture } from '../../../src/features/capture/clear';
import { allowDeciding, captureIdle, drainCaptures, loadContext } from '../../../src/features/capture/drain';
import { safeMessage } from '../../../src/features/capture/transaction';

let s: CaptureSetup;
let warn: jest.SpyInstance;
const check = (o: Partial<CaptureItem> = {}) => item({ status: 'check', reason: 'new_message', signedAmount: -25_000, currency: 'IQD', ...o });
const add = async (...items: CaptureItem[]) => {
  for (const i of items) await s.store.addItem(i);
};
/** The words of `shop` in the message. */
const nameIn = (text: string, shop = 'Hiwa Market') => {
  const tokens = captureTokens(text);
  for (let from = 0; from < tokens.length; from++)
    for (let to = from; to < tokens.length; to++) if (nameText(text, tokens, { from, to }) === shop) return { from, to };
  throw new Error('no such words');
};
const form = (o: Partial<CaptureForm> = {}): CaptureForm => ({
  action: 'spent', amountIndex: 0, reading: 'plain', amount: 25_000, name: nameIn(paid()), payeeName: 'Hiwa Market',
  accountId: 'Card', otherAccountId: null, categoryId: s.cat('Groceries'), date: DATE, ...o,
});
const moveForm = (o: Partial<CaptureForm> = {}) =>
  form({ action: 'move_out', name: null, payeeName: '', otherAccountId: 'Wallet', categoryId: null, ...o });
const balances = async () => [await s.balance('Card'), await s.balance('Wallet')];
const RECONCILED = "This transaction is reconciled, so it can't be changed or deleted here. Your reconciled balance would no longer match.";
const client = () => (s.db as any).$client;
const close = async (id: string) => {
  const { budgetId: _b, updatedAt: _u, deleted: _d, ...a } = (await s.repo.get<Account>('accounts', id))!;
  await s.repo.upsert<Account>('accounts', { ...a, closed: true });
};

beforeEach(async () => {
  jest.spyOn(Date, 'now').mockReturnValue(NOW);
  warn = jest.spyOn(console, 'warn').mockImplementation(() => {});
  (clearNativeCapture as jest.Mock).mockReset().mockResolvedValue(undefined);
  s = await captureSetup();
  allowDeciding(s.repo, true);
});
afterEach(async () => {
  await captureIdle(s.db);
  expect(warn).not.toHaveBeenCalled();
  jest.restoreAllMocks();
});

describe('two shops one after the other, with only the payee typed', () => {
  // The first message of each pair guesses a wrong name, the second one the right name.
  test.each([
    ['a guess that is not the shop', (shop: string) => `Paid 12,000 IQD to counter, ${shop}`],
    ['English', (shop: string) => `Paid 12,000 IQD from your card at ${shop}`],
    ['Arabic', (shop: string) => `تم خصم 12,000 د.ع من بطاقتك •••• لدى ${shop}`],
  ])('the third message never gets the payee of the second (%s)', async (_, text) => {
    const pay = async (id: string, shop: string, payee: string, category: string) => {
      await add(check({ id, text: text(shop), signedAmount: -12_000 }));
      const ctx = await loadContext(s.target);
      const i = ctx.items.find((x) => x.id === id)!;
      const draft = { ...startDraft(i, ctx), payee, isPayeeTyped: true, categoryId: s.cat(category) };
      await saveCapture(s.target, id, checkDraft(i, draft, ctx).form!);
      await captureIdle(s.db);
    };
    await pay('a', 'yasmin', 'Yasmin Cafe', 'Fuel');
    await pay('b', 'carrefour', 'Carrefour', 'Groceries');
    await add(item({ id: 'c', postedAt: POSTED + 3 * HOUR, text: text('yasmin') }));
    await drainCaptures(s.target);
    const third = (await s.stored('c'))!;
    const payees = await s.repo.list<Payee>('payees');
    expect(payees.find((p) => p.id === third.payeeId)?.name).toBe('Yasmin Cafe');
    expect(third).toMatchObject({ amount: -12_000, categoryId: s.cat('Fuel'), approved: false });
    // Only a name that is the payee as typed is remembered.
    expect((await s.store.names()).filter((n) => n.key !== 'carrefour')).toEqual([]);
  });
});

describe('Save', () => {
  test('writes an approved row, a rule, the name, and the item as saved without its text', async () => {
    await add(check());
    const changed = jest.fn();
    s.store.onChange(changed);
    await saveCapture(s.target, 'i1', form({ payeeName: 'Hiwa', categoryId: s.cat('Fuel') }));
    const payee = (await s.repo.list<Payee>('payees')).find((p) => p.name === 'Hiwa')!;
    expect(payee).toMatchObject({ defaultCategoryId: s.cat('Fuel') });
    expect(await s.rows()).toEqual([
      expect.objectContaining({
        id: 'i1', accountId: 'Card', amount: -25_000, date: DATE, time: '14:05', payeeId: payee.id, categoryId: s.cat('Fuel'),
        approved: true, categorySource: 'captured', name: null,
      }),
    ]);
    expect(await s.store.rules()).toEqual([rule({ id: expect.any(String) as unknown as string })]);
    expect(await s.store.names()).toEqual([{ key: 'hiwa market', payeeId: payee.id }]);
    expect(await s.store.items()).toEqual([
      item({ status: 'saved', text: null, signedAmount: -25_000, currency: 'IQD', transactionId: 'i1' }),
    ]);
    expect(changed).toHaveBeenCalled();
  });

  test('without a name the rule keeps the payee', async () => {
    await add(check());
    await saveCapture(s.target, 'i1', form({ name: null }));
    expect(await s.store.rules()).toEqual([
      rule({ id: expect.any(String) as unknown as string, shape: PAID_SHAPE.replace('{name}', 'hiwa market'), payeeId: 'p-hiwa' }),
    ]);
    expect(await s.store.names()).toEqual([]);
  });

  test.each([
    ['a balance, beside the payment in words', 'Paid IQD 25 ألف at Hiwa Market. Balance IQD 25,000', 1],
    ['the amount in words', 'Paid IQD 25 ألف at Hiwa Market. Balance IQD 25,000', 0],
    ['one of two equal amounts', 'Paid IQD 25,000 at Hiwa Market. Total IQD 25,000', 0],
    ['a balance that is alone', 'Balance IQD 25,000 at Hiwa Market', 0],
  ])('whatever a screen sends, %s is entered but teaches nothing', async (_, text, amountIndex) => {
    await add(check({ text }));
    await saveCapture(s.target, 'i1', form({ amountIndex, name: nameIn(text) }));
    expect((await s.rows()).map((t) => t.amount)).toEqual([-25_000]);
    expect(await s.store.rules()).toEqual([]);
  });

  test('a second Save of the same item adds nothing, also at the same time', async () => {
    await add(check());
    await Promise.all([saveCapture(s.target, 'i1', form()), saveCapture(s.target, 'i1', form({ amount: 1_000 }))]);
    await saveCapture(s.target, 'i1', form({ amount: 2_000 }));
    expect((await s.rows()).map((t) => t.amount)).toEqual([-25_000]);
  });

  test('Save during a drain that enters the same message gives one row', async () => {
    await s.store.saveRule(rule());
    await add(item());
    await Promise.all([drainCaptures(s.target), saveCapture(s.target, 'i1', form())]);
    expect(await s.rows()).toHaveLength(1);
  });

  test('a failure leaves everything as it was, and says nothing about the message', async () => {
    await add(check());
    client().exec("create trigger dies before insert on capture_rules begin select raise(abort, 'You paid'); end");
    await expect(saveCapture(s.target, 'i1', form({ payeeName: 'New Shop' }))).rejects.toThrow(new Error(CAPTURE_FAILED));
    expect(await s.rows()).toEqual([]);
    expect(await s.repo.list('payees')).toHaveLength(1);
    expect(await s.store.items()).toEqual([check()]);
  });

  test('after Save the next message of that shape and name enters by itself, and so does one that waits', async () => {
    const text = paid('Zagros Test Shop');
    await add(check({ text }), check({ id: 'i2', text, postedAt: POSTED + HOUR }), check({ id: 'other', text: SENT, postedAt: POSTED + 3 * HOUR }));
    await saveCapture(s.target, 'i1', form({ name: nameIn(text, 'Zagros Test Shop'), payeeName: 'Zagros' }));
    await captureIdle(s.db);
    expect(await s.stored('i2')).toMatchObject({ approved: false, categorySource: 'captured', amount: -25_000, categoryId: s.cat('Groceries') });
    expect(await s.store.item('i2')).toMatchObject({ status: 'entered' });
    expect(await s.store.item('other')).toMatchObject({ status: 'check', reason: 'new_message' });
    await add(item({ id: 'i3', text, postedAt: POSTED + 2 * HOUR }));
    await drainCaptures(s.target);
    expect(await s.stored('i3')).toMatchObject({ approved: false });
    expect(await s.rows()).toHaveLength(3);
  });

  test('before the first sync has ended Save writes its own row and decides nothing else', async () => {
    allowDeciding(s.repo, false);
    await add(check(), check({ id: 'i2', postedAt: POSTED + HOUR }));
    await saveCapture(s.target, 'i1', form());
    await captureIdle(s.db);
    expect((await s.rows()).map((t) => t.id)).toEqual(['i1']);
    expect(await s.store.item('i2')).toMatchObject({ status: 'waiting' });
  });

  test('Save is finished when its own row is written: the drain that follows can neither hold it up nor fail it', async () => {
    const queue = readCaptureQueue as jest.Mock;
    let fail = (_e: Error) => {};
    queue.mockImplementationOnce(() => new Promise((_, reject) => (fail = reject)));
    await add(check(), check({ id: 'i2', postedAt: POSTED + HOUR }));
    await saveCapture(s.target, 'i1', form()); // the phone has not answered yet
    expect(await s.store.item('i1')).toMatchObject({ status: 'saved' });
    client().exec("create trigger dies before update on capture_items begin select raise(abort, 'You paid'); end");
    await new Promise((r) => setTimeout(r, 0));
    fail(new Error('You paid'));
    await captureIdle(s.db);
    expect(warn.mock.calls).toEqual([['New captured payments could not be stored.'], ['Captured payments could not be entered.']]);
    warn.mockClear();
    expect((await s.rows()).map((t) => t.id)).toEqual(['i1']);
    expect(await s.store.item('i2')).toMatchObject({ status: 'waiting' });
  });

  test('an amount that is no whole number is refused in plain words', async () => {
    await add(check());
    for (const amount of [0.5, NaN]) await expect(saveCapture(s.target, 'i1', form({ amount }))).rejects.toThrow(new Error('Amount must be more than 0'));
  });

  test('Not a payment writes only an exact ignore rule, erases the text and hides the next one', async () => {
    await add(check({ signedAmount: null, currency: null }), check({ id: 'i2', postedAt: POSTED + HOUR }), check({ id: 'i3', text: paid('Zagros Test Shop') }));
    await saveCapture(s.target, 'i1', form({ action: 'ignore' }));
    await captureIdle(s.db);
    expect(await s.rows()).toEqual([]);
    expect(await s.store.rules()).toEqual([
      rule({ id: expect.any(String) as unknown as string, shape: PAID_SHAPE.replace('{name}', 'hiwa market'), action: 'ignore' }),
    ]);
    expect(await s.store.names()).toEqual([]);
    expect(await s.store.item('i1')).toEqual(item({ status: 'done', text: null }));
    expect(await s.store.item('i2')).toMatchObject({ status: 'done', text: null, transactionId: null });
    expect(await s.store.item('i3')).toMatchObject({ status: 'check' });
  });

  test('Refund adds the amount with its category; Money in without one stays uncategorised', async () => {
    await add(check(), check({ id: 'i2', text: 'Salary 25,000 IQD', postedAt: POSTED + HOUR }));
    await saveCapture(s.target, 'i1', form({ action: 'refund' }));
    await saveCapture(s.target, 'i2', form({ action: 'money_in', name: null, payeeName: '', categoryId: null }));
    expect(await s.stored('i1')).toMatchObject({ amount: 25_000, categoryId: s.cat('Groceries'), approved: true });
    expect(await s.stored('i2')).toMatchObject({ amount: 25_000, categoryId: null, payeeId: null, approved: true });
    // Neither enters by itself next time.
    await add(item({ id: 'i3', postedAt: POSTED + 5 * HOUR }));
    await drainCaptures(s.target);
    expect(await s.store.item('i3')).toMatchObject({ status: 'check', reason: 'money_in' });
  });

  test('a move writes a transfer, whose row in the account of the app is the item\'s; no name is taught', async () => {
    await add(check({ text: SENT }), check({ id: 'i2', pkg: 'fast', text: RECEIVED, postedAt: POSTED + 5 * HOUR }));
    await saveCapture(s.target, 'i1', moveForm({ name: { from: 0, to: 0 }, payeeName: 'Somebody' }));
    expect(await s.stored('i1')).toMatchObject({ accountId: 'Card', amount: -25_000, kind: 'transfer', approved: true, categorySource: 'captured' });
    await saveCapture(s.target, 'i2', moveForm({ action: 'move_in', accountId: 'Wallet', otherAccountId: 'Card', amount: 7_000 }));
    expect(await s.stored('i2')).toMatchObject({ accountId: 'Wallet', amount: 7_000, kind: 'transfer' });
    expect(await balances()).toEqual([-32_000, 32_000]);
    expect(await s.store.rules()).toEqual([
      rule({ id: expect.any(String) as unknown as string, shape: SENT_SHAPE, action: 'move_out', otherAccountId: 'Wallet' }),
    ]);
    expect(await s.store.names()).toEqual([]);
    expect(await s.repo.list('payees')).toHaveLength(1);
  });

  test('an amount that the message does not say is saved, but not taught', async () => {
    await add(check());
    await saveCapture(s.target, 'i1', form({ amount: 26_000 }));
    expect(await s.stored('i1')).toMatchObject({ amount: -26_000 });
    expect(await s.store.rules()).toEqual([]);
  });

  test('the reading that the owner picked is taught, with the currency of the account', async () => {
    await add(check({ text: 'Fuel IQD 25.000' }));
    await saveCapture(s.target, 'i1', form({ name: null, reading: 'thousands' }));
    await add(item({ id: 'i2', text: 'Fuel IQD 30.000', postedAt: POSTED + HOUR }));
    await drainCaptures(s.target);
    expect(await s.stored('i2')).toMatchObject({ amount: -30_000 });
  });

  test('a date the owner changed comes without the time of the message', async () => {
    await add(check());
    await saveCapture(s.target, 'i1', form({ date: '2026-12-20' }));
    expect(await s.stored('i1')).toMatchObject({ date: '2026-12-20', time: null });
  });

  test('refuses an account that cannot take the payment, and keeps the message', async () => {
    await add(check());
    const refused = (f: CaptureForm) => expect(saveCapture(s.target, 'i1', f)).rejects;
    await refused(form({ accountId: 'Dollars' })).toThrow('This message is in IQD. Pick an account in IQD.');
    await refused(form({ accountId: 'Loan' })).toThrow('Pick a cash, card or wallet account.');
    await refused(form({ accountId: 'missing' })).toThrow('Account not found');
    await refused(moveForm({ otherAccountId: null })).toThrow('Account not found');
    await refused(moveForm({ otherAccountId: 'Dollars' })).toThrow('This message is in IQD. Pick an account in IQD.');
    await refused(moveForm({ otherAccountId: 'Card' })).toThrow('Cannot transfer to the same account');
    await refused(form({ amount: 0 })).toThrow('Amount must be more than 0');
    await close('Card');
    await refused(form()).toThrow('Card is closed.');
    expect(await s.rows()).toEqual([]);
    expect(await s.store.items()).toEqual([check()]);
    expect(await s.store.rules()).toEqual([]);
  });

  test('a row that exists with the id of the item is never written over', async () => {
    await add(check());
    const t = await s.services.addTransaction({ id: 'i1', accountId: 'Card', date: DATE, amount: -30_000 });
    await saveCapture(s.target, 'i1', form());
    expect(await s.rows()).toEqual([t]);
    expect(await s.store.item('i1')).toMatchObject({ status: 'entered', transactionId: 'i1' });
  });

  test('a message that is gone is refused, and so is a Save that a clear overtakes', async () => {
    await expect(saveCapture(s.target, 'i1', form())).rejects.toThrow('This message is no longer here.');
    await add(check());
    const saving = saveCapture(s.target, 'i1', form());
    const clearing = clearCapture(s.db);
    await expect(saving).rejects.toThrow('Payment capture was turned off.');
    await clearing;
    expect(await s.rows()).toEqual([]);
    await add(check());
    const again = saveCapture(s.target, 'i1', form());
    stopCapture();
    await expect(again).rejects.toThrow('Payment capture was turned off.');
    expect(await s.rows()).toEqual([]);
  });

  test('no message text gets into the ledger', async () => {
    await add(check());
    await saveCapture(s.target, 'i1', form());
    expect(JSON.stringify([await s.rows(), await s.repo.list('payees')])).not.toMatch(PRIVATE);
    expect(JSON.stringify(client().prepare('select * from capture_items').all())).not.toMatch(PRIVATE);
  });
});

test('Remove drops one message and teaches nothing', async () => {
  await add(check(), check({ id: 'i2', postedAt: POSTED + HOUR }));
  await removeCapture(s.target, 'i1');
  expect(await s.store.items()).toEqual([item({ status: 'done', text: null }), check({ id: 'i2', postedAt: POSTED + HOUR })]);
  expect([await s.rows(), await s.store.rules()]).toEqual([[], []]);
});

describe('Same payment', () => {
  test('links the row that is there, and writes nothing', async () => {
    const t = await s.services.addTransaction({ accountId: 'Card', date: DATE, amount: -25_000 });
    await add(check());
    await samePayment(s.target, 'i1', t.id);
    expect(await s.rows()).toEqual([t]);
    expect(await s.store.items()).toEqual([
      item({ status: 'done', text: null, transactionId: t.id, signedAmount: -25_000, currency: 'IQD' }),
    ]);
    expect(await s.store.rules()).toEqual([]);
  });

  test('of a transfer, links the row in the account of the app, whichever was found', async () => {
    const [from, to] = await s.services.addTransfer({ fromAccountId: 'Card', toAccountId: 'Wallet', amount: 25_000, date: DATE });
    await add(check({ text: SENT }), check({ id: 'i2', pkg: 'fast', text: RECEIVED }));
    await samePayment(s.target, 'i1', to.id);
    await samePayment(s.target, 'i2', from.id);
    expect((await s.store.items()).map((i) => i.transactionId)).toEqual([from.id, to.id]);
  });

  test('without a row it is an update of another message', async () => {
    await add(check());
    await samePayment(s.target, 'i1', null);
    // It keeps its amount, so that the next repeat asks.
    expect(await s.store.items()).toEqual([item({ status: 'done', text: null, signedAmount: -25_000, currency: 'IQD' })]);
  });

  test('refuses a row that was deleted', async () => {
    const t = await s.services.addTransaction({ accountId: 'Card', date: DATE, amount: -25_000 });
    await s.services.deleteTransaction(t.id);
    await add(check());
    await expect(samePayment(s.target, 'i1', t.id)).rejects.toThrow('Transaction not found');
    expect(await s.store.items()).toEqual([check()]);
  });
});

describe('Same payment for a repeated message', () => {
  const post = async (id: string, minutes: number, o: Partial<CaptureItem> = {}) => {
    await add(item({ id, postedAt: POSTED + minutes * MINUTE, ...o }));
    await drainCaptures(s.target);
    return (await s.store.item(id))!;
  };
  const asks = { status: 'check', reason: 'same_again' };

  test('a chain of repeats, each within 10 minutes of the one before, asks every time', async () => {
    await s.store.saveRule(rule());
    expect(await post('a', 0)).toMatchObject({ status: 'entered' });
    expect(await post('b', 9)).toMatchObject(asks);
    await samePayment(s.target, 'b', null);
    expect(await s.store.item('b')).toMatchObject({ status: 'done', transactionId: 'a', text: null, reason: null });
    expect(await post('c', 18)).toMatchObject(asks);
    await samePayment(s.target, 'c', null);
    expect(await s.store.item('c')).toMatchObject({ status: 'done', transactionId: 'a' });
    expect(await post('d', 27)).toMatchObject(asks);
    expect(await s.balance('Card')).toBe(-25_000);
    // Past the 10 minutes it is another payment.
    await removeCapture(s.target, 'd');
    expect(await post('e', 40)).toMatchObject({ status: 'entered' });
  });

  test('also when the first one has no row yet, or no longer', async () => {
    await s.store.saveRule(rule());
    await add(check({ id: 'a', reason: 'already_entered' }));
    expect(await post('b', 9)).toMatchObject(asks);
    await samePayment(s.target, 'b', null);
    expect(await s.store.item('b')).toEqual(
      item({ id: 'b', postedAt: POSTED + 9 * MINUTE, status: 'done', text: null, signedAmount: -25_000, currency: 'IQD' }),
    );
    expect(await post('c', 18)).toMatchObject(asks);

    expect(await post('x', 100)).toMatchObject({ status: 'entered' });
    expect(await post('y', 109)).toMatchObject(asks);
    await s.services.deleteTransaction('x');
    await samePayment(s.target, 'y', null);
    expect(await s.store.item('y')).toMatchObject({ status: 'done', transactionId: null, signedAmount: -25_000 });
    expect(await post('z', 118)).toMatchObject(asks);
  });

  test('a repeat of a move is linked too, and the other app still finds its side', async () => {
    await s.store.saveRule(rule({ shape: SENT_SHAPE, action: 'move_out', otherAccountId: 'Wallet' }));
    await s.store.saveRule(rule({ pkg: 'fast', shape: RECEIVED_SHAPE, action: 'move_in', otherAccountId: 'Card' }));
    await post('a', 0, { text: SENT });
    expect(await post('b', 9, { text: SENT })).toMatchObject(asks);
    await samePayment(s.target, 'b', null);
    expect(await post('in', 12, { pkg: 'fast', text: RECEIVED })).toMatchObject({ status: 'done' });
    expect(await post('c', 18, { text: SENT })).toMatchObject(asks);
    expect(await balances()).toEqual([-25_000, 25_000]);
  });

  test('a message that is not a payment never counts, not even one that had an amount before', async () => {
    await s.store.saveRule(rule({ shape: SENT_SHAPE }));
    // Two wordings with one amount: this one is taught as Not a payment while the second message of it waits.
    await add(check({ id: 'n1' }), check({ id: 'n2', postedAt: POSTED + MINUTE }));
    await saveCapture(s.target, 'n1', form({ action: 'ignore' }));
    await captureIdle(s.db);
    expect(await s.store.item('n2')).toMatchObject({ status: 'done', transactionId: null, signedAmount: null, currency: null });
    expect(await post('p', 5, { text: SENT })).toMatchObject({ status: 'entered' });
  });
});

describe("It's this bill", () => {
  const schedule = (o: object = {}) =>
    s.services.createSchedule(
      { accountId: 'Card', categoryId: s.cat('Rent'), name: 'Rent', amount: -25_000, rule: { freq: 'month', every: 1 }, startDate: '2026-12-24', remind: false, ...o },
      DATE,
    );
  const next = async (id: string) => (await s.repo.get<ScheduledTransaction>('scheduled_transactions', id))!.nextDate;

  test('enters the occurrence dated the payment date and advances the schedule, once', async () => {
    const bill = await schedule();
    await add(check({ reason: 'scheduled' }), check({ id: 'i2', reason: 'scheduled' }));
    await isScheduledBill(s.target, 'i1', bill.id, DATE, '2026-12-24');
    await isScheduledBill(s.target, 'i1', bill.id, DATE, '2026-12-24');
    // Also when another message, or a retry, is said to be the same occurrence.
    await isScheduledBill(s.target, 'i2', bill.id, DATE, '2026-12-24');
    const id = occurrenceId(bill.id, '2026-12-24');
    expect(await s.rows()).toEqual([expect.objectContaining({ id, date: DATE, approved: true, scheduleId: bill.id, amount: -25_000 })]);
    expect(await next(bill.id)).toBe('2027-01-24');
    expect((await s.store.items()).map((i) => [i.status, i.transactionId, i.text])).toEqual([['saved', id, null], ['saved', id, null]]);
  });

  test('after the schedule entered it by itself, only links it', async () => {
    const bill = await schedule();
    await s.services.autoEnterDue('2026-12-24');
    await add(check({ reason: 'scheduled' }));
    await isScheduledBill(s.target, 'i1', bill.id, DATE, '2026-12-24');
    expect(await s.rows()).toHaveLength(1);
    expect(await next(bill.id)).toBe('2027-01-24');
  });

  test('refuses when the next date has moved on, and keeps the message', async () => {
    const bill = await schedule();
    await s.services.skipNext(bill.id);
    await add(check({ reason: 'scheduled' }));
    await expect(isScheduledBill(s.target, 'i1', bill.id, DATE, '2026-12-24')).rejects.toThrow('The next date of this bill has changed.');
    expect([await s.rows(), await s.store.items()]).toEqual([[], [check({ reason: 'scheduled' })]]);
  });

  test('a scheduled transfer links the row in the account of the app; a bill of another account is refused', async () => {
    const move = await schedule({ transferAccountId: 'Wallet', categoryId: null });
    await add(check({ id: 'i1', pkg: 'fast' }), check({ id: 'i2', pkg: 'fast' }));
    await isScheduledBill(s.target, 'i1', move.id, DATE, '2026-12-24');
    expect(await s.stored((await s.store.item('i1'))!.transactionId!)).toMatchObject({ accountId: 'Wallet', amount: 25_000 });
    const bill = await schedule();
    await expect(isScheduledBill(s.target, 'i2', bill.id, DATE, '2026-12-24')).rejects.toThrow('This bill is in another account.');
    expect(await next(bill.id)).toBe('2026-12-24');
    expect(await balances()).toEqual([-25_000, 25_000]);
  });
});

describe('It was a move', () => {
  /** FIB's message was entered as a plain payment; FastPay's asks. */
  async function halfEntered() {
    await s.store.saveRule(rule({ shape: SENT_SHAPE }));
    await s.store.saveRule(rule({ pkg: 'fast', shape: RECEIVED_SHAPE, action: 'move_in', otherAccountId: 'Card' }));
    await add(item({ text: SENT }), item({ id: 'i2', pkg: 'fast', text: RECEIVED, postedAt: POSTED + MINUTE }));
    await drainCaptures(s.target);
    expect(await s.store.item('i2')).toMatchObject({ status: 'check', reason: 'other_side' });
  }

  test('leaves one transfer and no plain row, unapproved, each message with its own row', async () => {
    await halfEntered();
    await wasAMove(s.target, 'i2', 'i1');
    await wasAMove(s.target, 'i2', 'i1');
    const rows = await s.rows();
    expect(rows).toHaveLength(2);
    expect(rows.every((t) => t.kind === 'transfer' && !t.approved && t.categorySource === 'captured' && t.date === DATE)).toBe(true);
    expect(await s.stored('i1')).toMatchObject({ deleted: true });
    const [first, second] = await s.store.items();
    expect(second).toMatchObject({ status: 'entered', transactionId: 'i2', signedAmount: 25_000 });
    expect(await s.stored('i2')).toMatchObject({ accountId: 'Wallet', amount: 25_000 });
    expect(await s.stored(first.transactionId!)).toMatchObject({ accountId: 'Card', amount: -25_000, transferPeerId: 'i2' });
    expect(await balances()).toEqual([-25_000, 25_000]);
  });

  test('a second real move of the same amount is not taken for the first', async () => {
    await halfEntered();
    await wasAMove(s.target, 'i2', 'i1');
    await s.store.saveRule(rule({ shape: SENT_SHAPE, action: 'move_out', otherAccountId: 'Wallet' }));
    for (const [hours, a, b] of [[3, 'i3', 'i4'], [6, 'i6', 'i5']] as const) {
      const at = POSTED + hours * HOUR;
      // The apps tell it in either order.
      await add(
        item({ id: a, text: SENT, postedAt: hours === 3 ? at : at + MINUTE }),
        item({ id: b, pkg: 'fast', text: RECEIVED, postedAt: hours === 3 ? at + MINUTE : at }),
      );
    }
    await drainCaptures(s.target);
    expect(await balances()).toEqual([-75_000, 75_000]);
    expect((await s.store.items()).every((i) => i.status === 'entered' || i.status === 'done')).toBe(true);
  });

  test('keeps the memo, the flag and the cleared state of the row it replaces', async () => {
    const cleared = async (id: string) =>
      (await s.rows()).filter((t) => t.accountId === id && t.cleared !== 'uncleared').reduce((n, t) => n + t.amount, 0);
    // Out of Card, and into Wallet: either leg can be the one that was typed.
    for (const [accountId, amount, pkg] of [['Card', -25_000, 'fast'], ['Wallet', 7_000, 'fib']] as const) {
      const typed = await s.services.addTransaction({ accountId, date: DATE, amount, name: 'my memo' });
      await s.services.updateTransaction(typed.id, { cleared: 'cleared', flag: 'flag' });
      await add(check({ id: pkg, pkg, reason: 'other_side', signedAmount: -amount }));
      await wasAMove(s.target, pkg, typed.id);
      const own = (await s.stored(pkg))!;
      expect(own).toMatchObject({ cleared: 'uncleared', flag: null, amount: -amount });
      expect(await s.stored(own.transferPeerId!)).toMatchObject({ accountId, amount, name: 'my memo', flag: 'flag', cleared: 'cleared' });
    }
    expect(await balances()).toEqual([-32_000, 32_000]);
    expect([await cleared('Card'), await cleared('Wallet')]).toEqual([-25_000, 7_000]);
  });

  test('the memo survives a later edit of the move', async () => {
    const typed = await s.services.addTransaction({ accountId: 'Wallet', date: DATE, amount: 7_000, name: 'my memo' });
    await add(check({ reason: 'other_side', signedAmount: -7_000 }));
    await wasAMove(s.target, 'i1', typed.id);
    await s.services.updateTransfer('i1', { fromAccountId: 'Card', toAccountId: 'Wallet', amount: 8_000, date: DATE });
    expect((await s.rows()).map((t) => t.name)).toEqual(['my memo', 'my memo']);
  });

  test('refuses a row that is not the other half, and an app without an account', async () => {
    await halfEntered();
    const other = await s.services.addTransaction({ accountId: 'Card', date: DATE, amount: -7_000 });
    const mine = await s.services.addTransaction({ accountId: 'Wallet', date: DATE, amount: -25_000 });
    const refused = (id: string) => expect(wasAMove(s.target, 'i2', id)).rejects;
    await refused(other.id).toThrow('This payment has another amount, so it is not the other half of the move.');
    await refused(mine.id).toThrow('Cannot transfer to the same account');
    await s.services.updateTransaction('i1', { cleared: 'reconciled' });
    await refused('i1').toThrow(RECONCILED);
    await s.services.updateTransaction('i1', { cleared: 'uncleared', force: true });
    await s.store.saveApps([]);
    await refused('i1').toThrow('No account for IQD');
    expect((await s.rows()).filter((t) => t.kind === 'transfer')).toEqual([]);
    expect(await s.store.item('i2')).toMatchObject({ status: 'check' });
  });
});

describe('Possible duplicates', () => {
  const save = async (o: Partial<CaptureForm> = {}, i: Partial<CaptureItem> = {}) => {
    await add(check(i));
    await saveCapture(s.target, i.id ?? 'i1', form(o));
  };

  test('Remove deletes only the captured row, and links the message to the one that stays', async () => {
    await save();
    const typed = await s.services.addTransaction({ accountId: 'Card', date: DATE, amount: -25_000 });
    await removeDuplicate(s.target, 'i1');
    expect(await s.rows()).toEqual([typed]);
    expect(await s.store.item('i1')).toMatchObject({ status: 'done', transactionId: typed.id, text: null });
    await removeDuplicate(s.target, 'i1');
    expect(await s.rows()).toEqual([typed]);
  });

  test('Remove can be undone: the captured one and its message are as they were', async () => {
    await s.store.saveRule(rule());
    await add(item());
    await drainCaptures(s.target);
    await s.services.addTransaction({ accountId: 'Card', date: DATE, amount: -25_000 });
    const before = [await s.rows(), await s.store.items()];
    expect(before[1]).toMatchObject([{ status: 'entered', text: paid() }]);
    const undo = (await removeDuplicate(s.target, 'i1'))!;
    expect(await s.store.item('i1')).toMatchObject({ status: 'done', text: null });
    await undo();
    const same = (rows: Transaction[]) => rows.map((t) => ({ ...t, updatedAt: '' })).sort((x, y) => (x.id < y.id ? -1 : 1));
    expect(same(await s.rows())).toEqual(same(before[0] as Transaction[]));
    expect(await s.store.items()).toEqual(before[1]);
    // Settled before: nothing to undo.
    const again = await removeDuplicate(s.target, 'i1');
    expect(again).not.toBeNull();
    expect(await removeDuplicate(s.target, 'i1')).toBeNull();
  });

  test('Undoing it after capture was turned off brings the payment back, and no message', async () => {
    await save();
    await s.services.addTransaction({ accountId: 'Card', date: DATE, amount: -25_000 });
    const undo = (await removeDuplicate(s.target, 'i1'))!;
    await turnOffCapture(s.db);
    await undo();
    expect((await s.rows()).map((t) => t.amount)).toEqual([-25_000, -25_000]);
    expect(await s.store.items()).toEqual([]);
  });

  test('Undoing it says in plain words why it cannot', async () => {
    await save();
    await s.services.addTransaction({ accountId: 'Card', date: DATE, amount: -25_000 });
    const undo = (await removeDuplicate(s.target, 'i1'))!;
    await close('Card');
    await expect(undo()).rejects.toThrow(new UndoRefused("This payment can't be brought back: Card is closed now."));
    await expect(undo()).rejects.toBeInstanceOf(UndoRefused);
    expect(await s.store.item('i1')).toMatchObject({ status: 'done', text: null });
  });

  test('Remove refuses when the other payment is gone, so the last record of it stays', async () => {
    await save();
    const typed = await s.services.addTransaction({ accountId: 'Card', date: DATE, amount: -25_000 });
    await s.services.deleteTransaction(typed.id);
    await expect(removeDuplicate(s.target, 'i1')).rejects.toThrow('This payment is no longer there twice.');
    expect((await s.rows()).map((t) => t.id)).toEqual(['i1']);
  });

  test('Remove refuses a reconciled row in plain words', async () => {
    await save();
    await s.services.updateTransaction('i1', { cleared: 'reconciled' });
    await s.services.addTransaction({ accountId: 'Card', date: DATE, amount: -25_000 });
    await expect(removeDuplicate(s.target, 'i1')).rejects.toThrow(new Error(RECONCILED));
    expect(RECONCILED).not.toMatch(/force|:/);
    expect(await s.rows()).toHaveLength(2);
  });

  test('Remove refuses a move that is paired with a plain row in one account', async () => {
    await save(moveForm(), { text: SENT });
    for (const [accountId, amount] of [['Card', -25_000], ['Wallet', 25_000]] as const) {
      const typed = await s.services.addTransaction({ accountId, date: DATE, amount });
      await expect(removeDuplicate(s.target, 'i1')).rejects.toThrow(
        'This was entered as a move between two accounts, and the other payment is only one side of it. Delete the other payment instead.',
      );
      expect(await s.rows()).toHaveLength(3);
      await s.services.deleteTransaction(typed.id);
    }
    expect(await balances()).toEqual([-25_000, 25_000]);
  });

  test('Remove takes a move that was also typed as a move, and relinks both messages', async () => {
    await save(moveForm(), { text: SENT });
    await s.store.saveRule(rule({ pkg: 'fast', shape: RECEIVED_SHAPE, action: 'move_in', otherAccountId: 'Card' }));
    await add(item({ id: 'i2', pkg: 'fast', text: RECEIVED, postedAt: POSTED + MINUTE }));
    await drainCaptures(s.target);
    expect(await s.store.item('i2')).toMatchObject({ status: 'done' });
    const [from, to] = await s.services.addTransfer({ fromAccountId: 'Card', toAccountId: 'Wallet', amount: 25_000, date: DATE });
    await removeDuplicate(s.target, 'i1');
    expect((await s.rows()).map((t) => t.id).sort()).toEqual([from.id, to.id].sort());
    expect((await s.store.items()).map((i) => i.transactionId)).toEqual([from.id, to.id]);
    expect(await balances()).toEqual([-25_000, 25_000]);
  });

  test('Remove refuses a move paired with a move to a third account', async () => {
    await s.repo.upsert<Account>('accounts', { id: 'Third', name: 'Third', type: 'cash', currency: 'IQD', closed: false, sort: 0, icon: null });
    await save(moveForm(), { text: SENT });
    await s.services.addTransfer({ fromAccountId: 'Card', toAccountId: 'Third', amount: 25_000, date: DATE });
    await expect(removeDuplicate(s.target, 'i1')).rejects.toThrow('only one side of it');
    expect(await s.rows()).toHaveLength(4);
  });

  test('Keep both marks the item', async () => {
    await save();
    await keepBoth(s.target, 'i1');
    expect(await s.store.item('i1')).toMatchObject({ keepBoth: true, status: 'saved' });
    expect(await s.rows()).toHaveLength(1);
  });
});

describe('Turn off', () => {
  test('keeps the transactions and forgets the rest', async () => {
    await add(check(), check({ id: 'i2', text: SENT }));
    await saveCapture(s.target, 'i1', form());
    await turnOffCapture(s.db);
    expect(await s.rows()).toHaveLength(1);
    const ctx = await loadContext(s.target);
    expect([ctx.apps, ctx.rules, ctx.names, ctx.items]).toEqual([[], [], [], []]);
    expect(clearNativeCapture).toHaveBeenCalledTimes(1);
  });

  test('says so when a part failed, after trying both', async () => {
    await add(check());
    (clearNativeCapture as jest.Mock).mockRejectedValueOnce(new Error('Ref ••••'));
    await expect(turnOffCapture(s.db)).rejects.toThrow(new Error('Payment capture could not be turned off completely. Try again.'));
    expect(await s.store.items()).toEqual([]);
    jest.spyOn(s.store, 'clear').mockRejectedValueOnce(new Error('Ref ••••'));
    await expect(turnOffCapture(s.db)).rejects.toThrow('Try again.');
    await turnOffCapture(null);
    expect(clearNativeCapture).toHaveBeenCalledTimes(3);
  });
});

test('a message that the drain entered meanwhile is past every answer', async () => {
  await s.store.saveRule(rule());
  await add(item());
  await drainCaptures(s.target);
  const typed = await s.services.addTransaction({ accountId: 'Wallet', date: DATE, amount: 25_000 });
  const [rows, items] = [await s.rows(), await s.store.items()];
  await saveCapture(s.target, 'i1', form({ action: 'ignore' }));
  await removeCapture(s.target, 'i1');
  await samePayment(s.target, 'i1', typed.id);
  await isScheduledBill(s.target, 'i1', 'any', DATE, DATE);
  await wasAMove(s.target, 'i1', typed.id);
  expect(await s.rows()).toEqual(rows);
  expect(await s.store.items()).toEqual(items);
  expect(await s.store.rules()).toEqual([rule()]);
});

test('only a plain error of our own keeps its message', () => {
  class DriverError extends Error {}
  expect(safeMessage(new Error('Account not found'))).toBe('Account not found');
  for (const e of [new DriverError('You paid'), Object.assign(new Error('You paid'), { code: 'E' }), new Error('You paid', { cause: 1 }), 'You paid', null])
    expect(safeMessage(e)).toBe(CAPTURE_FAILED);
});

test('what is taught here is what decide reads', async () => {
  await add(check());
  await saveCapture(s.target, 'i1', form());
  const ctx = await loadContext(s.target);
  expect(decide(item({ id: 'new', postedAt: POSTED + HOUR }), ctx)).toMatchObject({ kind: 'enter' });
});

describe('Turn on', () => {
  const QI: CaptureApp = { pkg: 'qi', label: 'Qi', iqdAccountId: 'Wallet', usdAccountId: null };
  const isOn = (enabled: boolean) => (captureStatus as jest.Mock).mockReset().mockResolvedValue({ enabled });
  const enable = enableCapture as jest.Mock;
  const clear = clearNativeCapture as jest.Mock;
  beforeEach(() => {
    isOn(false);
    enable.mockReset().mockResolvedValue(undefined);
  });

  test('the first time, empties the phone and the tables, stores the apps, and only then enables', async () => {
    await s.store.saveRule(rule());
    const order: string[] = [];
    clear.mockImplementation(async () => void order.push('clear'));
    enable.mockImplementation(async () => void order.push(`enable with ${(await s.store.apps()).map((a) => a.pkg)}`));
    await turnOnCapture(s.db, [QI]);
    expect(order).toEqual(['clear', 'enable with qi']);
    expect(enable).toHaveBeenCalledWith(['qi']);
    expect(await s.store.rules()).toEqual([]);
  });

  test('while it is on, only changes the apps', async () => {
    isOn(true);
    await s.store.saveRule(rule());
    await turnOnCapture(s.db, [QI]);
    expect(clear).not.toHaveBeenCalled();
    expect(await s.store.apps()).toEqual([QI]);
    expect(enable).toHaveBeenCalledWith(['qi']);
    expect(await s.store.rules()).toHaveLength(1);
  });

  test('left on by an earlier budget: this budget has no apps, so the phone is emptied first', async () => {
    isOn(true);
    await s.store.saveApps([]);
    await turnOnCapture(s.db, [QI]);
    expect(clear).toHaveBeenCalledTimes(1);
  });

  test('when the phone cannot be emptied, nothing is enabled and the message says what to do', async () => {
    clear.mockRejectedValue(new Error('Paid 5,000 IQD'));
    await expect(turnOnCapture(s.db, [QI])).rejects.toThrow(
      new Error(
        'Payment capture was not turned on, because old messages could not be deleted from this phone. Free up some space, restart the phone and try again.',
      ),
    );
    expect(enable).not.toHaveBeenCalled();
    expect((await s.store.apps()).map((a) => a.pkg)).not.toContain('qi');
  });

  test('when enabling fails, everything is erased again: Android may have it on in memory', async () => {
    enable.mockRejectedValue(new Error('storage'));
    await expect(turnOnCapture(s.db, [QI])).rejects.toThrow('Payment capture could not be turned on. Try again.');
    expect(clear).toHaveBeenCalledTimes(2);
    expect(await s.store.apps()).toEqual([]);
  });

  test('when a change of apps fails, what Budget learned stays', async () => {
    isOn(true);
    await s.store.saveRule(rule());
    enable.mockRejectedValue(new Error('storage'));
    await expect(turnOnCapture(s.db, [QI])).rejects.toThrow('Your apps could not be changed. Try again.');
    expect(clear).not.toHaveBeenCalled();
    expect(await s.store.rules()).toHaveLength(1);
  });

  test('a turn-off that did not finish is finished first, whatever else the phone says', async () => {
    (captureStatus as jest.Mock).mockResolvedValue({ enabled: true, clearPending: true });
    clear.mockRejectedValueOnce(new Error('storage'));
    await expect(turnOnCapture(s.db, [QI])).rejects.toThrow(/^Payment capture was not turned on, because old messages/);
    expect(enable).not.toHaveBeenCalled();
  });

  test('when the apps cannot be stored, it says so in the words of this step', async () => {
    const save = jest.spyOn(s.store, 'saveApps').mockRejectedValue(new Error(CAPTURE_FAILED));
    await expect(turnOnCapture(s.db, [QI])).rejects.toThrow('Payment capture could not be turned on. Try again.');
    isOn(true);
    save.mockRestore();
    await s.store.saveApps([QI]);
    jest.spyOn(s.store, 'saveApps').mockRejectedValue(new Error(CAPTURE_FAILED));
    await expect(turnOnCapture(s.db, [QI])).rejects.toThrow('Your apps could not be changed. Try again.');
    expect(enable).not.toHaveBeenCalled();
  });

  test('a sign-out that starts before enabling stops it', async () => {
    const save = s.store.saveApps;
    jest.spyOn(s.store, 'saveApps').mockImplementationOnce(async (apps) => {
      await save(apps);
      stopCapture();
    });
    await expect(turnOnCapture(s.db, [QI])).rejects.toThrow('Payment capture could not be turned on. Try again.');
    expect(enable).not.toHaveBeenCalled();
  });

  test('a sign-out meanwhile wins: capture does not stay on', async () => {
    enable.mockImplementationOnce(async () => clearCapture(s.db));
    await expect(turnOnCapture(s.db, [QI])).rejects.toThrow('Payment capture could not be turned on. Try again.');
    expect(clear).toHaveBeenCalledTimes(3); // before, by the sign-out, and after it
    expect(await s.store.apps()).toEqual([]);
  });

  test('a sign-out that is called off meanwhile erases nothing', async () => {
    isOn(true);
    await s.store.saveRule(rule());
    enable.mockImplementationOnce(async () => stopCapture());
    await turnOnCapture(s.db, [QI]);
    expect(clear).not.toHaveBeenCalled();
    expect(await s.store.apps()).toEqual([QI]);
    expect(await s.store.rules()).toHaveLength(1);
  });

  test('an unreadable state enables nothing, and the native error is not shown', async () => {
    (captureStatus as jest.Mock).mockRejectedValue(new Error('Paid 5,000 IQD'));
    await expect(turnOnCapture(s.db, [QI])).rejects.toThrow('Payment capture could not be turned on. Try again.');
    expect(enable).not.toHaveBeenCalled();
  });
});
