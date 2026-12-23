// Every app, account, name and message wording in this file is invented. None of them shows how a real payment app writes.
import React from 'react';
import { act, fireEvent, screen, waitFor, within } from '@testing-library/react-native';
import type { Transaction } from '../../../src/domain/types';
import { DATE, item, MINUTE, paid, POSTED } from '../../support/capture';
import { check, entered, mountCapture, pause, type Seeded, stopClock } from '../../support/captureScreens';

jest.mock('../../../src/platform/notificationCapture', () => ({
  captureAvailable: true,
  readCaptureQueue: async () => [],
  ackCaptureQueue: async () => {},
}));
jest.mock('../../../src/platform/fx', () => ({ fetchLiveRates: jest.fn(async () => ({})) }));
const mockPush = jest.fn();
const mockBack = jest.fn();
jest.mock('expo-router', () => ({
  ...jest.requireActual('expo-router'),
  useFocusEffect: (cb: () => void) => jest.requireActual('react').useEffect(() => cb(), [cb]),
  useRouter: () => ({ push: mockPush, back: mockBack, canGoBack: () => true, replace: jest.fn() }),
}));

import { CapturedCard } from '../../../src/features/capture/CapturedCard';
import { CapturedScreen } from '../../../src/features/capture/CapturedScreen';
import * as drain from '../../../src/features/capture/drain';
import { useRows } from '../../../src/features/shared/useRows';

beforeEach(() => {
  jest.clearAllMocks();
  stopClock();
});
afterEach(() => void jest.useRealTimers());

const list = async (seed?: (s: Seeded) => Promise<unknown>) => {
  const s = await mountCapture(() => <CapturedScreen />, seed);
  await screen.findByRole('header', { name: 'Captured' });
  return s;
};
const button = (name: string | RegExp) => screen.findByRole('button', { name });
const press = async (name: string | RegExp) => {
  await waitFor(() => expect(screen.getByRole('button', { name })).toBeEnabled());
  pause();
  await fireEvent.press(screen.getByRole('button', { name }));
};
const move = (s: Seeded, o: { approved?: boolean; name?: string } = {}) =>
  s.services.addTransfer({ id: 'm1', peerId: 'm2', fromAccountId: 'Card', toAccountId: 'Wallet', amount: 40_000, date: DATE, approved: false, categorySource: 'captured', ...o });
const typed = (s: Seeded, o: object = {}) => s.services.addTransaction({ id: 'typed', accountId: 'Card', date: '2026-12-21', amount: -25_000, payeeName: 'By hand', ...o });

describe('the Plan card', () => {
  const Card = () => <CapturedCard transactions={useRows<Transaction>('transactions')} />;

  test('counts, joined, and opens the list once for a double tap', async () => {
    await mountCapture(() => <Card />, async (s) => {
      await entered(s, 'a');
      await move(s); // one payment, not two
      await s.store.addItem(check({ id: 'c' }));
    });
    const card = await button('From your payment apps, 2 to approve · 1 to check');
    expect(within(screen.getByTestId('captured-card')).getByText('2 to approve · 1 to check')).toBeTruthy();
    pause();
    await fireEvent.press(card);
    await fireEvent.press(card);
    expect(mockPush.mock.calls).toEqual([['/captured']]);
  });

  test('messages that came in while Budget was open are decided when Plan gets focus', async () => {
    const s = await mountCapture(() => <Card />, (x) => x.store.addItem(item({ id: 'w' })));
    await waitFor(async () => expect((await s.store.items())[0]).toMatchObject({ status: 'check', reason: 'new_message' }));
  });

  test('counts possible duplicates and messages that wait to be decided', async () => {
    await mountCapture(() => <Card />, async (s) => {
      await entered(s, 'a');
      await typed(s);
      await s.services.approveTransaction('a');
      await s.store.addItem(item({ id: 'w' }));
    });
    expect(await button('From your payment apps, 1 to check · 1 possible duplicate')).toBeTruthy();
  });

  test('is hidden when there is nothing', async () => {
    const s = await mountCapture(() => <Card />, async (x) => {
      await typed(x, { approved: false }); // not captured
      await x.store.addItem(item({ id: 'd', status: 'done', text: null }));
    });
    await act(async () => void (await s.store.items()));
    expect(screen.queryByTestId('captured-card')).toBeNull();
  });
});

describe('ready to approve', () => {
  test('approves in place; a tap on the payment opens it', async () => {
    const s = await list((x) => entered(x, 'a'));
    expect(await screen.findByText('READY TO APPROVE')).toBeTruthy();
    await press('Hiwa Market, IQD −25,000, Groceries, Card, Today');
    expect(mockPush).toHaveBeenCalledWith({ pathname: '/add', params: { id: 'a' } });
    await press('Approve Hiwa Market, IQD −25,000');
    expect(await screen.findByText('Nothing to review.')).toBeTruthy();
    expect(await s.repo.get('transactions', 'a')).toMatchObject({ approved: true });
  });

  test('a move is one row, from its own side, and both sides are approved', async () => {
    const s = await list((x) => move(x));
    expect(await button('Transfer → Wallet, IQD −40,000, Card, Today')).toBeTruthy();
    expect(screen.getAllByText('Approve')).toHaveLength(1);
    await press(/^Approve/);
    await screen.findByText('Nothing to review.');
    expect((await s.rows()).map((t) => t.approved)).toEqual([true, true]);
  });

  test('a double tap approves one payment, also when the next one moves under the finger', async () => {
    const s = await list(async (x) => {
      await entered(x, 'a', { payeeName: 'First', text: null });
      await entered(x, 'b', { payeeName: 'Second', text: null });
    });
    await press(/^Approve First/);
    await waitFor(() => expect(screen.queryByText('First')).toBeNull());
    pause();
    const second = await button(/^Approve Second/);
    expect(second).toBeDisabled(); // too soon after the list moved, and it shows
    await fireEvent.press(second);
    expect(await s.repo.get('transactions', 'b')).toMatchObject({ approved: false });
    await press(/^Approve Second/);
    await screen.findByText('Nothing to review.');
  });

  test('the button that was pressed shows that it is working, and the others that they wait', async () => {
    const s = await list(async (x) => {
      await entered(x, 'a');
      await entered(x, 'b', { payeeName: 'Zagros' });
    });
    const [pressed, other] = [/^Approve Hiwa/, /^Approve Zagros/];
    let finish = () => {};
    jest.spyOn(s.services, 'approveTransaction').mockImplementation(() => new Promise((r) => (finish = r)));
    await press(pressed);
    expect((await button(pressed)).props.accessibilityState).toEqual({ disabled: true, busy: true });
    expect((await button(other)).props.accessibilityState).toEqual({ disabled: true });
    await act(async () => finish());
    for (const name of [pressed, other]) expect((await button(name)).props.accessibilityState).toEqual({ disabled: false });
  });

  test('an amount that changes under the finger is not approved by that tap', async () => {
    const s = await list((x) => entered(x, 'a'));
    await waitFor(() => expect(screen.getByRole('button', { name: /^Approve/ })).toBeEnabled());
    pause();
    await act(async () => void (await s.services.updateTransaction('a', { amount: -99_000 })));
    const changed = await button('Approve Hiwa Market, IQD −99,000');
    expect(changed).toBeDisabled();
    await waitFor(() => expect(screen.getByRole('button', { name: /^Approve/ })).toBeEnabled());
  });

  test('why an action failed is said also when its row has gone', async () => {
    const s = await list((x) => entered(x, 'a'));
    jest.spyOn(s.services, 'approveTransaction').mockImplementation(async () => {
      await s.services.deleteTransaction('a');
      throw new Error('Transaction not found');
    });
    await press(/^Approve/);
    await waitFor(() => expect(screen.queryByText('Hiwa Market')).toBeNull());
    expect(screen.getByText('Transaction not found')).toBeTruthy();
  });

  test('a refused action says why, at its row', async () => {
    const s = await list((x) => entered(x, 'a'));
    jest.spyOn(s.services, 'approveTransaction').mockRejectedValue(new Error('Transaction not found'));
    await press(/^Approve/);
    expect(await screen.findByText('Transaction not found')).toBeTruthy();
  });

  test('shows the message only while its text is kept', async () => {
    await list(async (x) => {
      await entered(x, 'a');
      await entered(x, 'b', { payeeName: 'Zagros', text: null });
    });
    await screen.findByText('Zagros');
    expect(screen.getAllByText(/You paid/)).toHaveLength(1);
  });

  test('without a category it says so', async () => {
    await list((x) => entered(x, 'a', { payeeName: 'Zagros', categoryId: null }));
    expect(await screen.findByText('Needs a category')).toBeTruthy();
  });
});

describe('check these', () => {
  test('shows app, time, amount, reason and message, oldest first, and opens the form', async () => {
    await list(async (x) => {
      await x.store.addItem(check({ id: 'late', postedAt: POSTED + MINUTE, reason: 'amount', text: paid('Zagros', '25.000') }));
      await x.store.addItem(check({ id: 'early' }));
    });
    expect(await screen.findByText('CHECK THESE')).toBeTruthy();
    const rows = screen.getAllByTestId(/^check-/).map((r) => r.props.testID);
    expect(rows).toEqual(['check-early', 'check-late']);
    const row = within(screen.getByTestId('check-early'));
    expect(row.getByText('FIB · Today 14:05')).toBeTruthy();
    expect(row.getByText('IQD −25,000')).toBeTruthy();
    expect(row.getByText('New kind of message')).toBeTruthy();
    expect(row.getByText(paid())).toBeTruthy();
    expect(within(screen.getByTestId('check-late')).queryByText(/^IQD/)).toBeNull(); // the amount is not certain
    await press(/^FIB, Today 14:05, IQD −25,000, New kind of message/);
    expect(mockPush).toHaveBeenCalledWith({ pathname: '/captured/[id]', params: { id: 'early' } });
  });

  test('a message that waits to be decided is shown as such', async () => {
    const spy = jest.spyOn(drain, 'drainCaptures').mockResolvedValue(undefined);
    await list((x) => x.store.addItem(item({ id: 'w' })));
    expect(await screen.findByText('Budget has not looked at this yet')).toBeTruthy();
    spy.mockRestore();
  });

  test('a message that came in while Budget was open is decided when the list opens', async () => {
    await list((x) => x.store.addItem(item({ id: 'w' })));
    expect(await screen.findByText('New kind of message')).toBeTruthy();
  });

  test('Arabic text has automatic direction and starts at the right; it cannot be selected', async () => {
    const text = 'تم دفع 25,000 د.ع إلى متجر Hiwa Market';
    await list((x) => x.store.addItem(check({ text })));
    const shown = await screen.findByText(text);
    expect(shown).toHaveStyle({ writingDirection: 'auto', textAlign: 'right' });
    expect(shown.props.selectable).toBe(false);
  });
});

describe('possible duplicates', () => {
  const pair = async (x: Seeded) => {
    await entered(x, 'a', { text: null });
    await typed(x);
  };

  test('Keep both hides the pair and keeps both', async () => {
    const s = await list(pair);
    expect(await screen.findByText('POSSIBLE DUPLICATES')).toBeTruthy();
    const card = within(screen.getByTestId('duplicate-a'));
    expect(card.getByText('Also entered: By hand, yesterday')).toBeTruthy();
    await press(/^Keep both/);
    await waitFor(() => expect(screen.queryByText('POSSIBLE DUPLICATES')).toBeNull());
    expect(await s.rows()).toHaveLength(2);
  });

  test('Remove the captured one leaves the other', async () => {
    const s = await list(pair);
    await press(/^Remove the captured one/);
    expect(await screen.findByText('Nothing to review.')).toBeTruthy();
    expect((await s.rows()).map((t) => t.id)).toEqual(['typed']);
  });

  test('a payment to approve says that it may be there already', async () => {
    await list(pair);
    expect(within(await screen.findByTestId('ready-a')).getByText('Also entered: By hand, yesterday')).toBeTruthy();
  });

  test('each side opens', async () => {
    await list(pair);
    await press('Also entered: By hand, yesterday');
    expect(mockPush).toHaveBeenCalledWith({ pathname: '/add', params: { id: 'typed' } });
  });

  test('a move beside only one of its halves is not removed: it says which one to delete', async () => {
    await list(async (x) => {
      await move(x);
      await x.store.addItem(item({ id: 'm1', status: 'entered', transactionId: 'm1', signedAmount: -40_000, currency: 'IQD', text: null }));
      await typed(x, { amount: -40_000 });
    });
    expect(await screen.findByText(/Delete the other payment instead\.$/)).toBeTruthy();
    expect(screen.queryByText('Remove the captured one')).toBeNull();
    expect(screen.getByText('Keep both')).toBeTruthy();
  });

  test('a reconciled payment is not offered for removal', async () => {
    await list(async (x) => {
      await pair(x);
      await x.repo.upsert<Transaction>('transactions', { ...(await x.repo.get<Transaction>('transactions', 'a'))!, cleared: 'reconciled' });
    });
    expect(await screen.findByText(/^This transaction is reconciled/)).toBeTruthy();
    expect(screen.queryByText('Remove the captured one')).toBeNull();
  });
});

test('damaged rules are read before the others, so that one taught again meanwhile is in one of them', async () => {
  const order: string[] = [];
  await list(async (x) => {
    for (const name of ['rules', 'damagedRules'] as const) {
      const read = x.store[name].bind(x.store) as () => Promise<any>;
      jest.spyOn(x.store, name).mockImplementation(() => (order.push(name), read()));
    }
  });
  await screen.findByText('Nothing to review.');
  expect(order.slice(0, 2)).toEqual(['damagedRules', 'rules']);
});

test('a list that cannot be read says so instead of "Nothing to review."', async () => {
  const warn = jest.spyOn(console, 'warn').mockImplementation(() => {});
  const spy = jest.spyOn(drain, 'drainCaptures').mockResolvedValue(undefined); // it has warnings of its own
  await list(async (x) => {
    await entered(x, 'a');
    jest.spyOn(x.store, 'items').mockRejectedValue(new Error('technical'));
  });
  expect(await screen.findByText('Captured payments could not be read or saved on this phone.')).toBeTruthy();
  expect(await button(/^Approve Hiwa Market/)).toBeTruthy();
  expect(screen.queryByText('Nothing to review.')).toBeNull();
  expect(warn.mock.calls).toEqual([['Captured payments could not be read.']]);
  warn.mockRestore();
  spy.mockRestore();
});
