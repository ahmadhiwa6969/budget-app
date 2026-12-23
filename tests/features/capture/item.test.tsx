// Every app, account, name and message wording in this file is invented. None of them shows how a real payment app writes.
import React from 'react';
import { act, fireEvent, screen, waitFor, within } from '@testing-library/react-native';
import { Keyboard } from 'react-native';
import type { CaptureItem } from '../../../src/domain/capture/types';
import type { Transaction } from '../../../src/domain/types';
import { DATE, item, MINUTE, paid, POSTED, rule, SENT, SENT_SHAPE } from '../../support/capture';
import { check, mountCapture, pause, type Seeded, stopClock } from '../../support/captureScreens';

jest.mock('../../../src/platform/notificationCapture', () => ({
  captureAvailable: true,
  readCaptureQueue: async () => [],
  ackCaptureQueue: async () => {},
}));
jest.mock('../../../src/platform/fx', () => ({ fetchLiveRates: jest.fn(async () => ({})) }));
const mockBack = jest.fn();
const mockReplace = jest.fn();
let mockCanGoBack = true;
/** What the navigator calls when the screen is on its way out, as by Android's back button. */
let mockOnRemove = () => {};
const mockNavigation = { addListener: (_: string, cb: () => void) => ((mockOnRemove = cb), () => {}) };
jest.mock('expo-router', () => ({
  ...jest.requireActual('expo-router'),
  useNavigation: () => mockNavigation,
  useRouter: () => ({ push: jest.fn(), back: mockBack, canGoBack: () => mockCanGoBack, replace: mockReplace }),
}));

import * as actions from '../../../src/features/capture/actions';
import { CaptureItemScreen } from '../../../src/features/capture/CaptureItemScreen';

beforeEach(() => {
  jest.clearAllMocks();
  mockCanGoBack = true;
  stopClock();
});
afterEach(() => {
  jest.restoreAllMocks();
  jest.useRealTimers();
});

const form = async (o: Partial<CaptureItem> = {}, seed?: (s: Seeded) => Promise<unknown>) => {
  const s = await mountCapture(() => <CaptureItemScreen id="i1" />, async (x) => {
    await x.store.addItem(check(o));
    await seed?.(x);
  });
  await screen.findByRole('header', { name: 'FIB' });
  await waitFor(() => expect(screen.getByRole('button', { name: 'Remove' })).toBeEnabled());
  pause();
  return s;
};
const press = async (name: string | RegExp) => {
  await waitFor(() => expect(screen.getByRole('button', { name })).toBeEnabled());
  await fireEvent.press(screen.getByRole('button', { name }));
  pause();
};
const word = async (w: string) => {
  await fireEvent.press(screen.getByRole('link', { name: w }));
  pause();
};
const save = () => screen.getByRole('button', { name: 'Save' });
const isOff = () => save().props.accessibilityState.disabled;
const isChosen = (name: string) => screen.getByRole('button', { name }).props.accessibilityState.selected;
const summary = () => screen.queryByTestId('summary')?.props.children ?? null;

describe('Save', () => {
  test('all is filled in: one tap enters it, teaches the wording and goes back', async () => {
    const s = await form();
    expect(screen.getByText('Today 14:05')).toBeTruthy();
    expect(screen.getByText('New kind of message')).toBeTruthy();
    expect(isChosen('Spent')).toBe(true);
    expect(screen.getByRole('button', { name: 'Amount, IQD 25,000' })).toBeTruthy();
    expect(screen.getByLabelText('Payee').props.value).toBe('Hiwa Market');
    expect(screen.getByRole('button', { name: 'Account, Card' })).toBeTruthy();
    expect(screen.getByRole('button', { name: 'Category, Groceries' })).toBeTruthy();
    expect(screen.getByText('Next time, Budget will enter messages like this for you to approve.')).toBeTruthy();
    expect(summary()).toBe('Spent · IQD −25,000 · Card');
    await press('Save');
    await waitFor(() => expect(mockBack).toHaveBeenCalledTimes(1));
    expect(await s.rows()).toEqual([
      expect.objectContaining({ id: 'i1', amount: -25_000, accountId: 'Card', payeeId: 'p-hiwa', categoryId: s.cat('Groceries'), approved: true, date: DATE, name: null }),
    ]);
    expect(await s.store.rules()).toHaveLength(1);
    expect(screen.queryByText('This message is no longer here.')).toBeNull();
  });

  test('a double tap saves once and leaves once; Save shows that it is working', async () => {
    const s = await form();
    let finish = () => {};
    const spy = jest.spyOn(actions, 'saveCapture').mockImplementation(() => new Promise((r) => (finish = r)));
    const button = save();
    await fireEvent.press(button);
    await fireEvent.press(button);
    pause();
    await fireEvent.press(button);
    expect(spy).toHaveBeenCalledTimes(1);
    expect(save().props.accessibilityState).toEqual({ disabled: true, busy: true });
    await act(async () => finish());
    expect(mockBack).toHaveBeenCalledTimes(1);
    expect(await s.rows()).toEqual([]);
  });

  test('leaving while it saves goes back once', async () => {
    await form();
    let finish = () => {};
    jest.spyOn(actions, 'saveCapture').mockImplementation(() => new Promise((r) => (finish = r)));
    await press('Save');
    await press('Back');
    await act(async () => finish());
    expect(mockBack).toHaveBeenCalledTimes(1);
  });

  test("Android's back button while it saves: it does not go back a second time", async () => {
    await form();
    let finish = () => {};
    jest.spyOn(actions, 'saveCapture').mockImplementation(() => new Promise((r) => (finish = r)));
    await press('Save');
    await act(async () => mockOnRemove());
    await act(async () => finish());
    expect(mockBack).not.toHaveBeenCalled();
  });

  test('right after the form opens, Save shows that it waits: that tap was for the list', async () => {
    await mountCapture(() => <CaptureItemScreen id="i1" />, (x) => x.store.addItem(check()));
    expect(await screen.findByRole('button', { name: 'Save' })).toBeDisabled();
    await waitFor(() => expect(save()).toBeEnabled());
  });

  test('a refused Save says why and stays', async () => {
    await form();
    jest.spyOn(actions, 'saveCapture').mockRejectedValue(new Error('Card is closed.'));
    await press('Save');
    expect(await screen.findByText('Card is closed.')).toBeTruthy();
    expect(mockBack).not.toHaveBeenCalled();
    expect(isOff()).toBe(false);
  });

  test('waits for an action, an amount, an account and, for a move, the other account', async () => {
    await form({ text: 'IQD 25.000 Hiwa Market', signedAmount: null }, (x) =>
      x.store.saveApps([{ pkg: 'fib', label: 'FIB', iqdAccountId: null, usdAccountId: null }]),
    );
    expect(isOff()).toBe(true);
    expect(summary()).toBeNull();
    await press('Moved to another account');
    expect(isOff()).toBe(true);
    await press('IQD 25,000');
    expect(isOff()).toBe(true);
    await press(/^Account, /);
    await press(/^Card/);
    expect(isOff()).toBe(true);
    await press(/^Other account, /);
    const list = within(screen.getByTestId('account-picker'));
    expect(list.getByText('Other account')).toBeTruthy();
    expect(list.queryByText('Card')).toBeNull();
    await press(/^Wallet/);
    expect(isOff()).toBe(false);
    expect(summary()).toBe('IQD 25,000 from Card to Wallet');
    await press('Moved in from another account');
    expect(summary()).toBe('IQD 25,000 from Wallet to Card');
    expect(screen.queryByLabelText('Payee')).toBeNull();
    expect(screen.queryByRole('button', { name: /^Category/ })).toBeNull();
  });

  test('Not a payment needs nothing else and enters nothing', async () => {
    const s = await form({ text: 'Offer: win IQD 5.000 today', signedAmount: null });
    await press('Not a payment');
    expect(screen.getByText('Budget will ignore messages like this from now on.')).toBeTruthy();
    expect(screen.queryByRole('button', { name: /^Account/ })).toBeNull();
    await press('Save');
    await waitFor(() => expect(mockBack).toHaveBeenCalled());
    expect(await s.rows()).toEqual([]);
    expect(await s.store.item('i1')).toMatchObject({ status: 'done', text: null });
  });

  test('Remove drops the message and teaches nothing', async () => {
    const s = await form();
    await press('Remove');
    await waitFor(() => expect(mockBack).toHaveBeenCalledTimes(1));
    expect(await s.store.item('i1')).toMatchObject({ status: 'done', text: null });
    expect(await s.store.rules()).toEqual([]);
  });

  test('opened from a link, it leaves to the list', async () => {
    mockCanGoBack = false;
    await form();
    await press('Remove');
    await waitFor(() => expect(mockReplace).toHaveBeenCalledWith('/captured'));
  });
});

describe('the amount', () => {
  test('IQD 25.000 can be two amounts: neither is chosen, and Save waits', async () => {
    const s = await form({ text: paid('Hiwa Market', '25.000'), signedAmount: null, reason: 'amount' });
    expect(isChosen('IQD 25,000')).toBe(false);
    expect(isChosen('IQD 25')).toBe(false);
    expect(isOff()).toBe(true);
    await press('IQD 25');
    expect(isChosen('IQD 25')).toBe(true);
    expect(summary()).toBe('Spent · IQD −25 · Card');
    await press('IQD 25,000');
    await press('Save');
    await waitFor(() => expect(mockBack).toHaveBeenCalled());
    expect(await s.rows()).toEqual([expect.objectContaining({ amount: -25_000 })]);
  });

  test('a single certain amount shows no choices; a balance beside it is one', async () => {
    await form();
    expect(screen.queryByRole('button', { name: 'IQD 25,000' })).toBeNull();
    await screen.unmount();
    await form({ text: 'You paid IQD 25,000 at Hiwa Market. Balance IQD 90,000' });
    expect(isChosen('IQD 25,000')).toBe(true);
    expect(isChosen('IQD 90,000')).toBe(false);
  });

  test('Done without a change keeps the payment and never teaches an equal balance beside it', async () => {
    const s = await form({ text: 'Balance IQD 25,000 after you paid IQD 25,000 at Hiwa Market' });
    await press('Amount, IQD 25,000');
    await fireEvent.press(within(screen.getByTestId('amount-sheet')).getByRole('button', { name: 'Done' }));
    await press('Save');
    await waitFor(() => expect(mockBack).toHaveBeenCalled());
    expect(await s.rows()).toEqual([expect.objectContaining({ amount: -25_000 })]);
    expect(await s.store.rules()).toEqual([]);
  });

  test('an amount that stands twice for no clear reason is saved, but not taught', async () => {
    const s = await form({ text: 'Paid IQD 25,000 at Hiwa Market. Total IQD 25,000', signedAmount: null });
    await press('IQD 25,000');
    expect(screen.getByText('Next time, Budget will ask about messages like this again.')).toBeTruthy();
    await press('Save');
    await waitFor(() => expect(mockBack).toHaveBeenCalled());
    expect(await s.rows()).toEqual([expect.objectContaining({ amount: -25_000 })]);
    expect(await s.store.rules()).toEqual([]);
  });

  test('another amount can be typed', async () => {
    await form();
    await press('Amount, IQD 25,000');
    const sheet = within(screen.getByTestId('amount-sheet'));
    await fireEvent.press(sheet.getByRole('button', { name: 'Delete digit' }));
    await fireEvent.press(sheet.getByRole('button', { name: 'Done' }));
    expect(screen.getByRole('button', { name: 'Amount, IQD 2,500' })).toBeTruthy();
    expect(screen.getByText('Next time, Budget will ask about messages like this again.')).toBeTruthy(); // it is not in the message
    expect(isOff()).toBe(false);
  });
});

describe('the name', () => {
  test('two taps select the words between them; Clear the name empties it', async () => {
    await form({ text: 'You paid IQD 25,000 at Blue River Tea House' });
    await press('Clear the name');
    expect(screen.queryByTestId('chosen-name')).toBeNull();
    await word('House');
    expect(screen.getByTestId('chosen-name')).toHaveTextContent('House');
    await word('River');
    expect(screen.getByTestId('chosen-name')).toHaveTextContent('River Tea House');
    expect(screen.getByLabelText('Payee').props.value).toBe('River Tea House');
  });

  test('a double tap on a word is one tap', async () => {
    await form();
    await press('Clear the name');
    const w = screen.getByRole('link', { name: 'Hiwa' });
    await fireEvent.press(w);
    await fireEvent.press(w);
    expect(screen.getByTestId('chosen-name')).toHaveTextContent('Hiwa');
  });

  test.each([
    ['Arabic', 'تم دفع 25,000 د.ع إلى متجر النور Center 24 في بغداد', 'متجر', '24', 'متجر النور Center 24'],
    ['Kurdish', 'IQD 25,000 درا بە بازاڕی هیوا Mall لە هەولێر', 'بازاڕی', 'Mall', 'بازاڕی هیوا Mall'],
  ])('%s: right to left, with Latin words and numbers', async (_, text, from, to, name) => {
    await form({ text, signedAmount: null });
    if (screen.queryByTestId('chosen-name')) await press('Clear the name');
    await word(from);
    const last = screen.queryByRole('link', { name: to });
    if (last) await word(to);
    else throw new Error(`${to} cannot be tapped`);
    expect(screen.getByLabelText('Payee').props.value).toBe(name);
    expect(screen.getByTestId('message-line-0')).toHaveStyle({ writingDirection: 'auto', textAlign: _ === 'Arabic' ? 'right' : 'left' });
  });

  test('amounts, arrows and guillemets cannot be tapped; the message is not selectable', async () => {
    await form({ text: 'Paid IQD 25,000 » Hiwa' });
    expect(screen.getAllByRole('link').map((l) => l.props.children)).toEqual(['Paid', 'Hiwa']);
    expect(screen.getByTestId('message-line-0').props.selectable).toBe(false);
  });

  test('another payee typed over a guessed name: the name is no longer chosen, and the exact wording is taught', async () => {
    const s = await form();
    expect(screen.getByTestId('chosen-name')).toHaveTextContent('Hiwa Market');
    await fireEvent.changeText(screen.getByLabelText('Payee'), 'Carrefour');
    expect(screen.queryByTestId('chosen-name')).toBeNull();
    await press('Save');
    await waitFor(() => expect(mockBack).toHaveBeenCalled());
    expect(await s.store.names()).toEqual([]);
    expect((await s.store.rules()).map((r) => r.shape)).toEqual(['payment ⏎ you paid {IQD} at hiwa market ref #']);
  });

  test('a message with "declined": nothing is chosen, so Save waits', async () => {
    await form({ text: 'Declined: you paid IQD 25,000 at Hiwa Market', reason: 'stop_word' });
    expect(isChosen('Spent')).toBe(false);
    expect(isOff()).toBe(true);
    await press('Spent');
    expect(isOff()).toBe(false);
  });

  test('a payee typed by hand is kept, and the name teaches it', async () => {
    const s = await form({ text: paid('HW MKT') });
    await fireEvent.changeText(screen.getByLabelText('Payee'), 'Hiwa Market');
    await word('MKT');
    await word('HW');
    expect(screen.getByLabelText('Payee').props.value).toBe('Hiwa Market');
    await press('Save');
    await waitFor(() => expect(mockBack).toHaveBeenCalled());
    expect(await s.store.names()).toEqual([{ key: 'hw mkt', payeeId: 'p-hiwa' }]);
  });
});

test('Money in starts without a category and can go to Ready to Assign; Spent never can', async () => {
  await form();
  await press('Money in');
  expect(screen.getByText('Next time, Budget will fill this in and ask you.')).toBeTruthy();
  await press(/^Category, Needs a category/);
  await press('Ready to Assign');
  expect(screen.getByRole('button', { name: 'Category, Ready to Assign' })).toBeTruthy();
  await press('Spent');
  await press('Category, Groceries'); // the category of the payee again
  expect(screen.queryByRole('button', { name: 'Ready to Assign' })).toBeNull();
});

describe('what may already stand for it', () => {
  const ANSWERS = ['Same payment', "It's this bill", 'It was a move'];
  const offered = () => ANSWERS.filter((a) => screen.queryByRole('button', { name: new RegExp(`^${a}`) }));
  const balances = async (s: Seeded) => {
    const rows = await s.repo.list<Transaction>('transactions');
    const of = (id: string) => rows.filter((t) => t.accountId === id).reduce((sum, t) => sum + t.amount, 0);
    return { Card: of('Card'), Wallet: of('Wallet') };
  };
  const typed = (x: Seeded, o: object = {}) => x.services.addTransaction({ id: 'typed', accountId: 'Card', date: DATE, amount: -25_000, payeeName: 'By hand', ...o });

  test('Same payment, for a payment that is there; it follows the form', async () => {
    const s = await form({}, typed);
    expect(screen.getByText('You may have entered this already')).toBeTruthy();
    expect(screen.getByText('Also entered: By hand, today')).toBeTruthy();
    expect(offered()).toEqual(['Same payment']);
    await press('Refund');
    expect(offered()).toEqual([]);
    expect(screen.queryByText('You may have entered this already')).toBeNull();
    await press('Spent');
    await press(/^Same payment/);
    await waitFor(() => expect(mockBack).toHaveBeenCalledTimes(1));
    expect(await s.rows()).toHaveLength(1);
    expect(await s.store.item('i1')).toMatchObject({ status: 'done', transactionId: 'typed' });
  });

  test("It's this bill", async () => {
    const s = await form({}, (x) =>
      x.services.createSchedule({ accountId: 'Card', amount: -25_000, payeeName: 'Gym', categoryId: x.cat('Rent'), rule: { freq: 'month', every: 1 }, startDate: '2026-12-23', remind: false }),
    );
    expect(screen.getByText('This looks like Gym, due 23 Dec 2026')).toBeTruthy();
    expect(offered()).toEqual(["It's this bill"]);
    await press(/^It's this bill/);
    await waitFor(() => expect(mockBack).toHaveBeenCalledTimes(1));
    expect(await s.rows()).toEqual([expect.objectContaining({ amount: -25_000, date: DATE })]);
  });

  const theirs = async (x: Seeded, o: Partial<Transaction> = {}) => {
    await x.services.addTransaction({ id: 'f1', accountId: 'Wallet', date: DATE, amount: 25_000, categoryId: null, approved: false, categorySource: 'captured' });
    if (o.cleared) await x.repo.upsert<Transaction>('transactions', { ...(await x.repo.get<Transaction>('transactions', 'f1'))!, ...o });
    await x.store.addItem(item({ id: 'f1', pkg: 'fast', postedAt: POSTED - MINUTE, status: 'entered', transactionId: 'f1', signedAmount: 25_000, currency: 'IQD' }));
  };

  test('It was a move', async () => {
    const s = await form({}, theirs);
    expect(screen.getByText('This may be the other side of a move')).toBeTruthy();
    expect(offered()).toEqual(['It was a move']);
    await press(/^It was a move/);
    await waitFor(() => expect(mockBack).toHaveBeenCalledTimes(1));
    expect((await s.rows()).map((t) => [t.kind, t.accountId, t.amount]).sort()).toEqual([
      ['transfer', 'Card', -25_000],
      ['transfer', 'Wallet', 25_000],
    ]);
  });

  test('a reconciled payment is named, but not offered as a move', async () => {
    await form({}, (x) => theirs(x, { cleared: 'reconciled' }));
    expect(screen.getByText('This may be the other side of a move')).toBeTruthy();
    expect(offered()).toEqual([]);
  });

  test('a repeat of a payment beside money received elsewhere: the repeat is said first, and every button keeps both balances right', async () => {
    const s = await form({ reason: 'same_again' }, async (x) => {
      await x.services.addTransaction({ id: 'w', accountId: 'Wallet', date: DATE, amount: 25_000, payeeName: 'Friend' });
      await x.store.addItem(item({ id: 'w', pkg: 'fast', postedAt: POSTED - 20 * MINUTE, status: 'saved', transactionId: 'w', signedAmount: 25_000, currency: 'IQD', text: null }));
      await x.services.addTransaction({ id: 'c', accountId: 'Card', date: DATE, amount: -25_000, payeeName: 'Hiwa Market', approved: false, categorySource: 'captured' });
      await x.store.addItem(item({ id: 'c', postedAt: POSTED - 2 * MINUTE, status: 'entered', transactionId: 'c', signedAmount: -25_000, currency: 'IQD' }));
    });
    expect(screen.getByText('Same amount a few minutes earlier')).toBeTruthy();
    expect(offered()).toEqual(['Same payment']); // a move from this message would count the payment twice
    await press('Same payment: Also entered: Hiwa Market, today');
    await waitFor(() => expect(mockBack).toHaveBeenCalledTimes(1));
    expect(await balances(s)).toEqual({ Card: -25_000, Wallet: 25_000 });
  });

  test('a payment typed by hand is offered, whatever reconciled money there is elsewhere', async () => {
    const s = await form({ reason: 'other_side' }, async (x) => {
      await typed(x);
      await theirs(x, { cleared: 'reconciled' });
    });
    expect(screen.getByText('You may have entered this already')).toBeTruthy();
    expect(offered()).toEqual(['Same payment']);
    await press(/^Same payment/);
    await waitFor(() => expect(mockBack).toHaveBeenCalledTimes(1));
    expect(await balances(s)).toEqual({ Card: -25_000, Wallet: 25_000 });
  });

  test('two answers are two buttons, each with what it is about', async () => {
    const s = await form({}, async (x) => {
      await typed(x);
      await theirs(x);
    });
    expect(screen.getByRole('button', { name: 'Same payment: Also entered: By hand, today' })).toBeTruthy();
    await press(/^It was a move: Also entered: /);
    await waitFor(() => expect(mockBack).toHaveBeenCalledTimes(1));
    expect((await balances(s)).Wallet).toBe(25_000);
  });

  test('a bill beside a payment that is there has no button, and says to skip it', async () => {
    const s = await form({}, async (x) => {
      await typed(x);
      await x.services.createSchedule({ accountId: 'Card', amount: -25_000, payeeName: 'Gym', categoryId: x.cat('Rent'), rule: { freq: 'month', every: 1 }, startDate: '2026-12-23', remind: false });
    });
    expect(screen.getByText('This looks like Gym, due 23 Dec 2026')).toBeTruthy();
    expect(screen.getByText('This payment is entered already. If it is this bill, skip the bill in Coming up.')).toBeTruthy();
    expect(offered()).toEqual(['Same payment']);
    await press(/^Same payment/);
    await waitFor(() => expect(mockBack).toHaveBeenCalledTimes(1));
    expect(await balances(s)).toEqual({ Card: -25_000, Wallet: 0 });
  });

  test('matches that do not fit say how many there are, and to scroll', async () => {
    await form({}, async (x) => {
      await typed(x);
      await theirs(x);
    });
    const HINT = '2 possible matches. Scroll to see all.';
    expect(screen.queryByText(HINT)).toBeNull();
    const list = screen.getByTestId('notices');
    await fireEvent(list, 'layout', { nativeEvent: { layout: { height: 200 } } });
    await fireEvent(list, 'contentSizeChange', 300, 200);
    expect(screen.queryByText(HINT)).toBeNull();
    await fireEvent(list, 'contentSizeChange', 300, 420);
    expect(screen.getByText(HINT)).toBeTruthy();
  });

  test('without an answer it says what to do, and that keeps both balances right', async () => {
    const s = await form({ reason: 'other_side' }, (x) => theirs(x, { cleared: 'reconciled' }));
    expect(screen.getByText(/^It is already in Wallet\. If this is the same money, choose Spent and save/)).toBeTruthy();
    await press('Save');
    await waitFor(() => expect(mockBack).toHaveBeenCalledTimes(1));
    expect(await balances(s)).toEqual({ Card: -25_000, Wallet: 25_000 });
  });

  test('another message without a payment is named by its time', async () => {
    await form({}, (x) => x.store.addItem(check({ id: 'i0', postedAt: POSTED - MINUTE })));
    expect(screen.getByRole('button', { name: 'Same payment: Other message: today 14:04' })).toBeTruthy();
  });

  test('a refused answer says why', async () => {
    await form({}, typed);
    jest.spyOn(actions, 'samePayment').mockRejectedValue(new Error('Transaction not found'));
    await press(/^Same payment/);
    expect(await screen.findByText('Transaction not found')).toBeTruthy();
    expect(offered()).toEqual(['Same payment']);
  });
});

describe('a message that goes away', () => {
  const GONE = 'This message is no longer here.';

  test('while its form is open: a calm way back, and no Save', async () => {
    const s = await form();
    await act(async () => void (await s.store.clear()));
    expect(await screen.findByText(GONE)).toBeTruthy();
    expect(screen.queryByRole('button', { name: 'Save' })).toBeNull();
    expect(mockBack).not.toHaveBeenCalled();
    await press('Back to the list');
    expect(mockBack).toHaveBeenCalledTimes(1);
  });

  test('only its text, once it is too old to keep', async () => {
    const s = await form();
    await act(async () => void (await s.store.updateItem('i1', { text: null })));
    await waitFor(() => expect(screen.queryByTestId('chosen-name')).toBeNull());
    expect(isOff()).toBe(true);
  });

  test('that was entered meanwhile', async () => {
    const s = await form();
    await act(async () => void (await s.store.updateItem('i1', { status: 'entered', transactionId: 'i1' })));
    expect(await screen.findByText(GONE)).toBeTruthy();
  });

  test('between the tap on Save and the write', async () => {
    const s = await form();
    jest.spyOn(actions, 'saveCapture').mockImplementation(async () => {
      await s.store.clear();
      throw new Error(GONE);
    });
    await press('Save');
    expect(await screen.findByText(GONE)).toBeTruthy();
    expect(mockBack).not.toHaveBeenCalled();
  });

  test('never was: an old link', async () => {
    await mountCapture(() => <CaptureItemScreen id="x" />);
    expect(await screen.findByText(GONE)).toBeTruthy();
  });
});

test('a taught move brings both accounts', async () => {
  await form({ text: SENT }, (x) => x.store.saveRule(rule({ shape: SENT_SHAPE, action: 'move_out', otherAccountId: 'Wallet' })));
  expect(summary()).toBe('IQD 25,000 from Card to Wallet');
  expect(screen.queryByRole('link')).toBeNull(); // a move has no payee
});

test('the keyboard lifts the form and Save above it', async () => {
  const listeners: Record<string, () => void> = {};
  jest.spyOn(Keyboard, 'addListener').mockImplementation(((name: string, cb: () => void) => {
    listeners[name] = cb;
    return { remove: () => {} };
  }) as any);
  let height = 0;
  jest.spyOn(Keyboard, 'isVisible').mockImplementation(() => height > 0);
  jest.spyOn(Keyboard, 'metrics').mockImplementation(() => ({ height }) as any);
  await form({}, async (x) => {
    const row = { accountId: 'Card', date: DATE, amount: -25_000 };
    await x.services.addTransaction({ ...row, payeeName: 'One' });
    await x.services.addTransaction({ ...row, payeeName: 'Two' });
  });
  expect(screen.getAllByText('You may have entered this already')).toHaveLength(2);
  height = 300;
  await act(async () => listeners.keyboardDidShow());
  expect(screen.getByTestId('capture-form')).toHaveStyle({ paddingBottom: 300 });
  // One line of what was found leaves room for the field.
  expect(screen.getByText('You may have entered this already').props.numberOfLines).toBe(1);
  expect(screen.getByTestId('summary').props.numberOfLines).toBe(1);
  expect(within(screen.getByTestId('save-bar')).getByRole('button', { name: 'Save' })).toBeTruthy();
});
