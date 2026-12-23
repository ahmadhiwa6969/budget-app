// Every message, name and account in this file is invented. None of them shows how a real payment app writes.
import type { CaptureItem } from '../../../src/domain/capture/types';
import type { ScheduledTransaction } from '../../../src/domain/types';
import { type CaptureSetup, captureSetup, DATE, item, MINUTE, POSTED } from '../../support/capture';
import { stopClock } from '../../support/captureScreens';

jest.mock('../../../src/platform/notificationCapture', () => ({
  captureAvailable: true,
  readCaptureQueue: jest.fn(async () => []),
  ackCaptureQueue: jest.fn(async () => {}),
  clearNativeCapture: jest.fn(async () => {}),
  captureStatus: jest.fn(async () => ({ enabled: false })),
  enableCapture: jest.fn(async () => {}),
}));

import { isScheduledBill, samePayment, wasAMove } from '../../../src/features/capture/actions';
import { type Answer, checkDraft, startDraft } from '../../../src/features/capture/checkForm';
import { captureIdle, loadContext } from '../../../src/features/capture/drain';

// The payment of 25,000 from Card is one payment, whatever else stands for it. Each button that the form offers must
// leave it in Card once, and the money that Wallet has received there once.

beforeEach(() => void stopClock());
afterEach(() => void jest.useRealTimers());

type Match = 'earlier' | 'open' | 'typed' | 'move' | 'bill' | 'transfer';
const seed: Record<Match, (s: CaptureSetup) => Promise<unknown>> = {
  /** A message a few minutes earlier, whose payment is entered. */
  earlier: async (s) => {
    await s.services.addTransaction({ id: 'c', accountId: 'Card', date: DATE, amount: -25_000, payeeName: 'Hiwa Market', approved: false, categorySource: 'captured' });
    await s.store.addItem(item({ id: 'c', postedAt: POSTED - 4 * MINUTE, status: 'entered', transactionId: 'c', signedAmount: -25_000, currency: 'IQD' }));
  },
  /** One nearer in time that still waits, so it has no payment. */
  open: (s) => s.store.addItem(check({ id: 'o', postedAt: POSTED - MINUTE })),
  typed: (s) => s.services.addTransaction({ id: 'typed', accountId: 'Card', date: DATE, amount: -25_000, payeeName: 'By hand' }),
  /** The other app has entered what Wallet received. */
  move: async (s) => {
    await s.services.addTransaction({ id: 'w', accountId: 'Wallet', date: DATE, amount: 25_000, payeeName: 'Friend' });
    await s.store.addItem(item({ id: 'w', pkg: 'fast', postedAt: POSTED - 20 * MINUTE, status: 'saved', transactionId: 'w', signedAmount: 25_000, currency: 'IQD', text: null }));
  },
  bill: (s) =>
    s.services.createSchedule({ accountId: 'Card', amount: -25_000, payeeName: 'Gym', categoryId: s.cat('Rent'), rule: { freq: 'month', every: 1 }, startDate: '2026-12-23', remind: false }),
  transfer: (s) =>
    s.services.createSchedule({ accountId: 'Card', transferAccountId: 'Wallet', amount: -25_000, name: 'Top up', rule: { freq: 'month', every: 1 }, startDate: '2026-12-23', remind: false }),
};
const check = (o: Partial<CaptureItem> = {}) => item({ status: 'check', reason: 'new_message', signedAmount: -25_000, currency: 'IQD', ...o });

async function formWith(matches: Match[]) {
  const s = await captureSetup();
  for (const m of matches) await seed[m](s);
  await s.store.addItem(check());
  const ctx = await loadContext(s.target);
  return { s, notices: checkDraft(check(), startDraft(check(), ctx), ctx).notices };
}
const act = (s: CaptureSetup, a: Answer) =>
  a.kind === 'same' ? samePayment(s.target, 'i1', a.transactionId)
  : a.kind === 'bill' ? isScheduledBill(s.target, 'i1', a.scheduleId, DATE, a.dueDate)
  : wasAMove(s.target, 'i1', a.transactionId);

const ALL: Match[] = ['earlier', 'open', 'typed', 'move', 'bill', 'transfer'];
const COMBINATIONS = Array.from({ length: 2 ** ALL.length }, (_, bits) => ALL.filter((_m, i) => bits & (1 << i)))
  // Typed and entered from a message at once is there twice already.
  .filter((m) => m.length > 0 && !(m.includes('earlier') && m.includes('typed')));

test.each(COMBINATIONS.map((m) => [m.join(' + '), m] as const))('%s: every button keeps both balances right', async (_, matches) => {
  const has = (m: Match) => matches.includes(m);
  const isThere = has('earlier') || has('typed');
  const { notices } = await formWith(matches);
  const kinds = [...new Set(notices.flatMap((n) => (n.answer ? [n.answer.kind] : [])))].sort();
  expect(kinds).toEqual(
    [
      // The bill that is a transfer would enter what Wallet received a second time.
      ...(!isThere && (has('bill') || (has('transfer') && !has('move'))) ? ['bill'] : []),
      ...(has('move') && !has('earlier') ? ['move'] : []),
      ...(isThere || has('open') ? ['same'] : []),
    ],
  );
  for (const at of notices.keys()) {
    const { s, notices: fresh } = await formWith(matches);
    const { answer } = fresh[at];
    if (!answer) continue;
    await act(s, answer);
    await captureIdle(s.db);
    // Accepted: a payment typed by hand beside a move shows both buttons, and Possible duplicates lists the two rows.
    const isTwice = answer.kind === 'move' && has('typed');
    // With only a message that still waits, the payment is entered from that one.
    const waits = answer.kind === 'same' && !isThere;
    const schedule = answer.kind === 'bill' ? await s.repo.get<ScheduledTransaction>('scheduled_transactions', answer.scheduleId) : null;
    const isTransfer = !!schedule?.transferAccountId;
    expect({ answer: answer.kind, Card: await s.balance('Card'), Wallet: await s.balance('Wallet') }).toEqual({
      answer: answer.kind,
      Card: waits ? 0 : isTwice ? -50_000 : -25_000,
      Wallet: has('move') || isTransfer ? 25_000 : 0,
    });
  }
});

test('a bill beside a payment that is there says to skip it', async () => {
  const SKIP = 'This payment is entered already. If it is this bill, skip the bill in Coming up.';
  const lines = async (...m: Match[]) => (await formWith(m)).notices.map((n) => [n.similar.kind, n.answer?.kind ?? n.hint]);
  expect(await lines('typed', 'bill')).toEqual([['transaction', 'same'], ['schedule', SKIP]]);
  expect(await lines('earlier', 'move', 'bill')).toEqual([['item', 'same'], ['schedule', SKIP]]);
  expect(await lines('typed', 'move', 'bill')).toEqual([['transaction', 'same'], ['other_side', 'move'], ['schedule', SKIP]]);
  expect(await lines('move', 'transfer')).toEqual([['other_side', 'move'], ['schedule', SKIP]]);
});
