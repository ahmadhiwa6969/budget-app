// Every message in this file is invented. None of them shows how a real payment app writes.
import { CAPTURE_FAILED } from '../../../src/data/captureStore';
import { createServices } from '../../../src/data/services';
import { createSqliteRepository } from '../../../src/data/sqliteRepository';
import { capturedId, otherLegId } from '../../../src/domain/capture/ids';
import { uuidv5 } from '../../../src/domain/uuid5';
import type { Account, Category, Payee, Transaction } from '../../../src/domain/types';
import type { QueuedNotification } from '../../../src/platform/notificationCapture';
import {
  type CaptureSetup, captureSetup, DATE, HOUR, item, MINUTE, NOW, paid, POSTED, PRIVATE, queued, RECEIVED, RECEIVED_SHAPE, rule, SENT, SENT_SHAPE,
} from '../../support/capture';

const mockPhone = { queue: [] as QueuedNotification[], isAvailable: true, acked: [] as number[] };
jest.mock('../../../src/platform/notificationCapture', () => ({
  get captureAvailable() {
    return mockPhone.isAvailable;
  },
  readCaptureQueue: jest.fn(async () => [...mockPhone.queue]),
  ackCaptureQueue: jest.fn(async (seqs: number[]) => {
    mockPhone.acked.push(...seqs);
    mockPhone.queue = mockPhone.queue.filter((e) => !seqs.includes(e.seq));
  }),
  clearNativeCapture: jest.fn(async () => {
    mockPhone.queue = [];
  }),
}));

import { withUndo, endUndo, takeUndo } from '../../../src/features/undo/undoOffer';
import { ackCaptureQueue, clearNativeCapture, readCaptureQueue } from '../../../src/platform/notificationCapture';
import { clearCapture, stopCapture } from '../../../src/features/capture/clear';
import { registerItems } from '../../../src/features/accounts/balances';
import { readyToApprove } from '../../../src/features/capture/captured';
import { allowDeciding, type CaptureTarget, drainCaptures, loadContext } from '../../../src/features/capture/drain';

let s: CaptureSetup;
let warn: jest.SpyInstance;
const idOf = (q: QueuedNotification) => capturedId('b1', q);
/** As earlier versions wrote it. */
const oldIdOf = (q: QueuedNotification) =>
  uuidv5(`b1|${q.pkg}|${q.key}|${q.when}|${q.text}`, '5d0c7a52-93d4-4c1b-9e0e-7f4b1a6c2d38');
const post = (...messages: QueuedNotification[]) => {
  mockPhone.queue.push(...messages);
  return messages.map(idOf);
};
const drain = () => drainCaptures(s.target);
const client = () => (s.db as any).$client;

beforeEach(async () => {
  Object.assign(mockPhone, { queue: [], isAvailable: true, acked: [] });
  for (const fn of [readCaptureQueue, ackCaptureQueue, clearNativeCapture]) (fn as jest.Mock).mockClear();
  jest.spyOn(Date, 'now').mockReturnValue(NOW);
  warn = jest.spyOn(console, 'warn').mockImplementation(() => {});
  s = await captureSetup();
  allowDeciding(s.repo, true);
});
afterEach(() => {
  // Whatever happened, nothing logged was more than a fixed phrase.
  for (const args of warn.mock.calls) {
    expect(args).toHaveLength(1);
    expect(args[0]).toEqual(expect.any(String));
    expect(args[0]).not.toMatch(PRIVATE);
  }
  jest.restoreAllMocks();
});

describe('what a message becomes', () => {
  test('a taught message becomes one unapproved captured transaction', async () => {
    await s.store.saveRule(rule());
    const [id] = post(queued());
    await drain();
    expect(await s.rows()).toEqual([
      expect.objectContaining({
        id, accountId: 'Card', date: DATE, time: '14:05', amount: -25_000, payeeId: 'p-hiwa', categoryId: s.cat('Groceries'),
        approved: false, categorySource: 'captured', name: null, kind: 'normal', scheduleId: null, budgetId: 'b1',
      }),
    ]);
    expect(await s.store.items()).toEqual([item({ id, status: 'entered', signedAmount: -25_000, currency: 'IQD', transactionId: id })]);
    expect(mockPhone.queue).toEqual([]);
    expect(warn).not.toHaveBeenCalled();
  });

  test('an unknown message becomes a check item and no transaction', async () => {
    const [id] = post(queued());
    await drain();
    expect(await s.rows()).toEqual([]);
    expect(await s.store.items()).toEqual([item({ id, status: 'check', reason: 'new_message', signedAmount: -25_000, currency: 'IQD' })]);
  });

  test('a message taught as Not a payment is done, without its text', async () => {
    await s.store.saveRule(rule({ shape: SENT_SHAPE, action: 'ignore' }));
    const [id] = post(queued({ text: SENT }));
    await drain();
    expect(await s.rows()).toEqual([]);
    expect(await s.store.items()).toEqual([item({ id, status: 'done', text: null })]);
  });

  test('oldest first: the second of two equal payments minutes apart asks', async () => {
    await s.store.saveRule(rule());
    const [second, first] = post(queued({ postedAt: POSTED + 5 * MINUTE }), queued());
    await drain();
    expect((await s.rows()).map((t) => t.id)).toEqual([first]);
    expect(await s.store.item(second)).toMatchObject({ status: 'check', reason: 'same_again' });
  });

  test('payments of one minute stand in the order they came, in the register and to approve, on every device', async () => {
    await s.store.saveRule(rule());
    const amounts = [7_000, 3_000, 9_000, 1_000, 8_000, 2_000];
    post(...amounts.map((n, i) => queued({ text: paid('Hiwa Market', n.toLocaleString('en')), postedAt: POSTED + i * 1_000 })));
    await drain();
    const rows = await s.rows();
    expect(new Set(rows.map((t) => `${t.date} ${t.time}`)).size).toBe(1);
    const expected = amounts.map((n) => -n);
    // Rows come from any database in any order: only what is on them counts.
    const mixed = [...rows].sort((a, b) => a.amount - b.amount);
    expect(readyToApprove(mixed).map((t) => t.amount)).toEqual(expected);
    const ledger = { transactions: mixed, subtransactions: [], accounts: await s.repo.list<Account>('accounts'), categories: await s.repo.list<Category>('categories'), payees: await s.repo.list<Payee>('payees') };
    expect(registerItems(ledger, { accountId: 'Card' }).map((r) => r.tx.amount)).toEqual([...expected].reverse());
  });

  test('a move is one transfer, and each message links to the row in the account of its own app', async () => {
    await s.store.saveRule(rule({ shape: SENT_SHAPE, action: 'move_out', otherAccountId: 'Wallet' }));
    await s.store.saveRule(rule({ pkg: 'fast', shape: RECEIVED_SHAPE, action: 'move_in', otherAccountId: 'Card' }));
    const [sent, received] = post(queued({ text: SENT }), queued({ pkg: 'fast', text: RECEIVED, postedAt: POSTED + MINUTE }));
    await drain();
    const rows = await s.rows();
    expect(rows).toHaveLength(2);
    expect(rows.every((t) => t.kind === 'transfer' && !t.approved && t.categorySource === 'captured' && t.name === null)).toBe(true);
    expect(await s.stored(sent)).toMatchObject({ accountId: 'Card', amount: -25_000 });
    const theirs = rows.find((t) => t.id !== sent)!;
    expect(theirs).toMatchObject({ id: otherLegId(sent), accountId: 'Wallet', amount: 25_000 });
    expect(await s.store.item(sent)).toMatchObject({ status: 'entered', transactionId: sent });
    expect(await s.store.item(received)).toMatchObject({ status: 'done', transactionId: theirs.id, text: null });

    // A second real move of the same amount, hours later, is another transfer.
    post(queued({ text: SENT, postedAt: POSTED + 3 * HOUR }), queued({ pkg: 'fast', text: RECEIVED, postedAt: POSTED + 3 * HOUR + MINUTE }));
    await drain();
    expect([await s.balance('Card'), await s.balance('Wallet')]).toEqual([-50_000, 50_000]);
  });

  test('a move told first by the receiving app links it to the receiving row', async () => {
    await s.store.saveRule(rule({ pkg: 'fast', shape: RECEIVED_SHAPE, action: 'move_in', otherAccountId: 'Card' }));
    const [id] = post(queued({ pkg: 'fast', text: RECEIVED }));
    await drain();
    expect(await s.stored(id)).toMatchObject({ accountId: 'Wallet', amount: 25_000 });
    expect([await s.balance('Card'), await s.balance('Wallet')]).toEqual([-25_000, 25_000]);
    expect(await s.store.item(id)).toMatchObject({ status: 'entered', transactionId: id });
  });

  test('the text of an entered message goes once its row is approved or deleted', async () => {
    await s.store.saveRule(rule());
    const [a, b, c] = post(queued(), queued({ postedAt: POSTED + HOUR }), queued({ postedAt: POSTED + 2 * HOUR }));
    await drain();
    await s.services.approveTransaction(a);
    await s.services.deleteTransaction(b);
    await drain();
    expect((await s.store.items()).map((i) => [i.id, i.text === null])).toEqual([[a, true], [b, true], [c, false]]);
  });

  test('nor while its approval, by a category for many payments, can still be undone', async () => {
    await s.store.saveRule(rule());
    const [id] = post(queued());
    await drain();
    await withUndo([id], async () => {
      const change = (await s.services.changeCategory([id], s.cat('Fuel'))).undo!;
      await drain();
      return async () => void (await s.services.undoCategoryChange(change));
    });
    await drain();
    expect(await s.stored(id)).toMatchObject({ approved: true, categoryId: s.cat('Fuel') });
    expect(await takeUndo()).toBe(true);
    await drain();
    expect(await s.stored(id)).toMatchObject({ approved: false, categoryId: s.cat('Groceries'), categorySource: 'captured' });
    expect((await s.store.item(id))!.text).toBe(paid());
  });

  test('but not while its deletion can still be undone', async () => {
    await s.store.saveRule(rule());
    const [id] = post(queued());
    await drain();
    await withUndo([id], async () => {
      const deletion = await s.services.deleteTransaction(id);
      await drain(); // Plan looks for messages as soon as the form has closed
      return () => s.services.undoDeletion(deletion);
    });
    await drain();
    expect((await s.store.item(id))!.text).not.toBeNull();
    expect(await takeUndo()).toBe(true);
    await drain();
    expect(await s.store.item(id)).toMatchObject({ status: 'entered', transactionId: id, text: paid() });
    const deletion = await s.services.deleteTransaction(id);
    await withUndo([id], async () => () => s.services.undoDeletion(deletion));
    endUndo();
    await drain();
    expect((await s.store.item(id))!.text).toBeNull();
  });
});

describe('never twice', () => {
  test('running the drain twice, or with the queue delivered again, writes nothing new', async () => {
    await s.store.saveRule(rule());
    const messages = [queued(), queued({ text: SENT, postedAt: POSTED + MINUTE })];
    post(...messages);
    await Promise.all([drain(), drain()]);
    await drain();
    const [rows, items] = [await s.rows(), await s.store.items()];
    expect(rows).toHaveLength(1);
    // The acknowledgement was lost, or the listener read the shade again after a reconnect.
    post(...messages.map((m) => ({ ...m, seq: m.seq + 1000 })));
    await drain();
    expect(await s.rows()).toEqual(rows);
    expect(await s.store.items()).toEqual(items);
    expect(mockPhone.queue).toEqual([]);
  });

  test('a post that an earlier version stored, or that comes again at another time, is the same post', async () => {
    await s.store.saveRule(rule());
    const q = queued();
    await s.store.addItem(item({ id: oldIdOf(q) }));
    post(q);
    await drain();
    expect((await s.rows()).map((t) => t.id)).toEqual([oldIdOf(q)]);
    expect(mockPhone.queue).toEqual([]);
    const next = queued({ postedAt: POSTED + 3 * HOUR });
    const [id] = post(next, { ...next, seq: next.seq + 1000, postedAt: next.postedAt + 700 });
    await drain();
    post({ ...next, seq: next.seq + 2000, postedAt: next.postedAt + 900 });
    await drain();
    expect((await s.store.items()).map((i) => i.id)).toEqual([oldIdOf(q), id]);
    expect(await s.rows()).toHaveLength(2);
  });

  test('a captured row the owner deleted is not written again', async () => {
    await s.store.saveRule(rule());
    const message = queued();
    const [id] = post(message);
    await drain();
    await s.services.deleteTransaction(id);
    post({ ...message, seq: 999 });
    await drain();
    expect(await s.rows()).toEqual([]);
    // Nor when the message has to be decided once more.
    await s.store.updateItem(id, { status: 'waiting', transactionId: null });
    await drain();
    expect(await s.rows()).toEqual([]);
    expect(await s.store.item(id)).toMatchObject({ status: 'entered', transactionId: id });
  });

  test('a waiting item whose row exists is only marked, and the row stays as the owner left it', async () => {
    await s.store.saveRule(rule());
    await s.store.addItem(item());
    const t = await s.services.addTransaction({ id: 'i1', accountId: 'Card', date: DATE, amount: -30_000, categoryId: s.cat('Fuel') });
    await drain();
    expect(await s.rows()).toEqual([t]);
    expect(await s.store.items()).toEqual([item({ status: 'entered', transactionId: 'i1', signedAmount: -30_000, currency: 'IQD' })]);
  });

  test('a run that dies half way leaves no payment without its message, and the next run decides it', async () => {
    await s.store.saveRule(rule());
    const [id] = post(queued());
    client().exec("create trigger dies before update on capture_items begin select raise(abort, 'power off'); end");
    await drain();
    expect(await s.rows()).toEqual([]);
    expect(await s.store.items()).toEqual([item({ id })]);
    expect(warn).toHaveBeenCalledTimes(1);
    client().exec('drop trigger dies');
    await drain();
    expect((await s.rows()).map((t) => t.id)).toEqual([id]);
  });

  test('a failed acknowledgement neither stops the run nor doubles a payment', async () => {
    await s.store.saveRule(rule());
    post(queued());
    (ackCaptureQueue as jest.Mock).mockRejectedValueOnce(new Error('Ref ••••'));
    await drain();
    await drain();
    expect(await s.rows()).toHaveLength(1);
    expect(mockPhone.queue).toEqual([]);
  });

  test('a queue that cannot be read does not stop what was stored before', async () => {
    await s.store.saveRule(rule());
    await s.store.addItem(item());
    (readCaptureQueue as jest.Mock).mockRejectedValueOnce(new Error('Ref ••••'));
    await drain();
    expect(await s.rows()).toHaveLength(1);
  });

  test('one run at a time; a call during a run repeats it once', async () => {
    await Promise.all([drain(), drain(), drain(), drain()]);
    expect(readCaptureQueue).toHaveBeenCalledTimes(2);
    await drain();
    expect(readCaptureQueue).toHaveBeenCalledTimes(3);
  });
});

describe('a call for another budget or repository during a run', () => {
  /** The same database, as another budget sees it. */
  const other = (budgetId: string): CaptureTarget => {
    const repo = createSqliteRepository(s.db, budgetId);
    allowDeciding(repo, true);
    return { db: s.db, repo, budgetId, services: createServices(repo, () => 1000) };
  };

  test('the run goes on with the latest one', async () => {
    await s.store.saveRule(rule());
    const [id] = post(queued());
    const run = drain();
    allowDeciding(s.repo, false); // its provider is gone
    await Promise.all([run, drainCaptures(other('b1'))]);
    expect(await s.store.item(id)).toMatchObject({ status: 'entered' });
    expect(await s.rows()).toHaveLength(1);
  });

  test('the old run stores nothing more', async () => {
    let answer = () => {};
    (readCaptureQueue as jest.Mock).mockImplementationOnce(() => new Promise((r) => (answer = () => r([...mockPhone.queue]))));
    const q = queued();
    post(q);
    const run = drain();
    const done = drainCaptures(other('b2'));
    answer();
    await Promise.all([run, done]);
    expect((await s.store.items()).map((i) => i.id)).toEqual([capturedId('b2', q)]);
  });

  test('the old run takes back what it was entering', async () => {
    await s.store.saveRule(rule());
    await s.store.addItem(item());
    const real = s.services.inTransaction;
    let done: Promise<void> | null = null;
    // The call comes when the row is written, but not yet for good.
    const add = jest.fn();
    s.target.services = {
      ...s.services,
      inTransaction: (fn) =>
        real((repo, write) =>
          fn(repo, {
            ...write,
            addTransaction: async (input) => {
              const row = await write.addTransaction(input);
              add();
              done ??= drainCaptures(other('b2'));
              return row;
            },
          }),
        ),
    };
    await drain();
    await done;
    expect(add).toHaveBeenCalledTimes(1);
    expect(await s.rows()).toEqual([]);
    expect(await s.store.items()).toEqual([item({ status: 'check', reason: 'no_account', signedAmount: -25_000, currency: 'IQD' })]);
    expect(warn).not.toHaveBeenCalled();
  });
});

describe('what cannot be saved', () => {
  const dollars = 'You spent USD 12.50 on fuel';
  const dollarRule = rule({ shape: 'you spent {USD} on fuel', currency: 'USD' });

  test('no exchange rate: the item stays under check with reason failed and the service message', async () => {
    for (const r of [dollarRule, rule()]) await s.store.saveRule(r);
    const [usd, iqd] = post(queued({ text: dollars }), queued());
    await drain();
    expect(await s.store.item(usd)).toEqual(
      item({
        id: usd, text: dollars, status: 'check', reason: 'failed', detail: 'No exchange rate for USD. Set one in Settings → Rates.',
        signedAmount: -1250, currency: 'USD',
      }),
    );
    // The others are entered all the same.
    expect((await s.rows()).map((t) => t.id)).toEqual([iqd]);
  });

  test('once a rate exists, the message is decided again; before that it is left alone', async () => {
    await s.store.saveRule(dollarRule);
    const [usd] = post(queued({ text: dollars }));
    await drain();
    const changed = jest.fn();
    s.store.onChange(changed);
    await drain();
    expect(changed).not.toHaveBeenCalled();
    s.setRate(1_310_000);
    await s.services.setManualRate('USD', 1_310_000);
    await drain();
    expect(await s.stored(usd)).toMatchObject({ amount: -1250, amountIqd: -16_375, approved: false });
    expect(await s.store.item(usd)).toMatchObject({ status: 'entered', reason: null, detail: null });
  });

  test('a message that failed for another reason stays with the owner when a rate comes', async () => {
    await s.services.setManualRate('USD', 1_310_000);
    const failed = item({ status: 'check', reason: 'failed', detail: CAPTURE_FAILED, signedAmount: -1250, currency: 'USD' });
    await s.store.addItem(failed);
    await drain();
    expect(await s.store.items()).toEqual([failed]);
  });

  test('when only the marking of the message fails, its payment is taken back with it', async () => {
    await s.store.saveRule(rule());
    const [id] = post(queued());
    client().exec("create trigger refuses before update on capture_items when new.status = 'entered' begin select raise(abort, 'You paid'); end");
    await drain();
    expect(await s.rows()).toEqual([]);
    expect(await s.store.item(id)).toMatchObject({ status: 'check', reason: 'failed', detail: CAPTURE_FAILED, transactionId: null });
  });

  test('a database error leaves a fixed phrase, and nothing of that payment', async () => {
    await s.store.saveRule(rule());
    const [bad, good] = post(queued(), queued({ postedAt: POSTED + HOUR }));
    client().exec(`create trigger refuses after insert on transactions when new.id = '${bad}' begin select raise(abort, 'You paid'); end`);
    await drain();
    expect(await s.store.item(bad)).toMatchObject({ status: 'check', reason: 'failed', detail: CAPTURE_FAILED });
    expect((await s.rows()).map((t) => t.id)).toEqual([good]);
    expect(await s.stored(bad)).toBeNull();
  });

  test('an error that ends the whole transaction leaves every message waiting', async () => {
    await s.store.saveRule(rule());
    const ids = post(...[0, 1, 2].map((n) => queued({ postedAt: POSTED + n * HOUR })));
    client().exec(`create trigger disk_full after insert on transactions when new.id = '${ids[1]}' begin select raise(rollback, 'full'); end`);
    await drain();
    expect(await s.rows()).toEqual([]);
    expect(await s.store.items()).toEqual(ids.map((id, n) => item({ id, postedAt: POSTED + n * HOUR })));
    client().exec('drop trigger disk_full');
    await drain();
    expect((await s.rows()).map((t) => t.id)).toEqual(ids);
  });

  test('nothing logged contains message text', async () => {
    post(queued());
    jest.spyOn(s.store, 'purge').mockRejectedValue(new Error(paid()));
    jest.spyOn(s.services, 'inTransaction').mockRejectedValue(new Error(paid()));
    await drain();
    expect(warn).toHaveBeenCalled(); // afterEach looks at what it said
  });

  test('message text is in no table that syncs, whatever became of the message', async () => {
    await s.store.saveRule(rule());
    post(queued(), queued({ text: paid('Zagros Test Shop'), postedAt: POSTED + 2 * HOUR }), queued({ text: paid('Hiwa Market', '7,000'), postedAt: POSTED + HOUR }));
    await drain();
    expect(await s.rows()).toHaveLength(2);
    for (const { name } of client().prepare("select name from sqlite_master where type = 'table' and name not like 'capture_%'").all())
      expect(JSON.stringify(client().prepare(`select * from ${name}`).all())).not.toMatch(/You paid|Ref •|••••|Zagros/);
  });
});

describe('stopping', () => {
  const nothingLeft = async () => {
    expect(await s.rows()).toEqual([]);
    expect(await s.store.items()).toEqual([]);
    expect(ackCaptureQueue).not.toHaveBeenCalled();
  };

  test('clearing during a drain writes nothing after', async () => {
    await s.store.saveRule(rule());
    let deliver = (_: QueuedNotification[]) => {};
    (readCaptureQueue as jest.Mock).mockImplementationOnce(() => new Promise((r) => (deliver = r)));
    const running = drain();
    await clearCapture(s.db);
    deliver([queued()]);
    await running;
    await nothingLeft();
    expect(await s.store.rules()).toEqual([]);
  });

  test('a drain that starts during a clear does nothing', async () => {
    post(queued());
    let finish = () => {};
    (clearNativeCapture as jest.Mock).mockImplementationOnce(() => new Promise<void>((r) => (finish = r)));
    const clearing = clearCapture(s.db);
    await drain();
    expect(readCaptureQueue).not.toHaveBeenCalled();
    finish();
    await clearing;
    await nothingLeft();
  });

  test.each([
    ['clearCapture', () => void clearCapture(s.db)],
    ['stopCapture', () => stopCapture()],
  ])('%s while a payment is being written takes that payment back', async (_name, stop) => {
    await s.store.saveRule(rule());
    post(queued());
    let hasStopped = false;
    const inTransaction = s.services.inTransaction;
    jest.spyOn(s.services, 'inTransaction').mockImplementation((fn: any) =>
      inTransaction((tx, write) =>
        fn(tx, {
          ...write,
          addTransaction: async (input: any) => {
            const t = await write.addTransaction(input);
            stop();
            hasStopped = true;
            return t;
          },
        }),
      ),
    );
    await drain();
    expect(hasStopped).toBe(true);
    expect(await s.rows()).toEqual([]);
    expect(warn).not.toHaveBeenCalled();
  });

  test('stopCapture keeps what is stored, and the next drain goes on', async () => {
    await s.store.saveRule(rule());
    await s.store.addItem(item());
    stopCapture();
    expect(await s.store.items()).toEqual([item()]);
    await drain();
    expect(await s.rows()).toHaveLength(1);
  });

  test('clearCapture empties the phone and the tables, and never throws', async () => {
    await s.store.addItem(item());
    await clearCapture(s.db);
    expect(clearNativeCapture).toHaveBeenCalledTimes(1);
    expect([await s.store.items(), await s.store.apps()]).toEqual([[], []]);

    // One part that fails does not keep the other.
    await s.store.addItem(item());
    (clearNativeCapture as jest.Mock).mockRejectedValueOnce(new Error('Ref ••••'));
    await clearCapture(s.db);
    expect(await s.store.items()).toEqual([]);
    jest.spyOn(s.store, 'clear').mockRejectedValueOnce(new Error('Ref ••••'));
    await clearCapture(s.db);
    expect(warn).toHaveBeenCalledTimes(2);
    await clearCapture(null);
    expect(clearNativeCapture).toHaveBeenCalledTimes(4);
  });
});

describe('what the drain leaves alone', () => {
  test('until the first sync has ended it stores and acknowledges, and decides nothing', async () => {
    allowDeciding(s.repo, false);
    await s.store.saveRule(rule());
    const [id] = post(queued());
    await drain();
    expect(await s.store.items()).toEqual([item({ id })]);
    expect(mockPhone.queue).toEqual([]);
    allowDeciding(s.repo, true);
    await drain();
    expect((await s.rows()).map((t) => t.id)).toEqual([id]);
  });

  test('messages of an app that this budget did not choose stay on the phone', async () => {
    const [mine] = post(queued(), queued({ pkg: 'someone.elses' }));
    await drain();
    expect((await s.store.items()).map((i) => i.id)).toEqual([mine]);
    expect(mockPhone.queue.map((q) => q.pkg)).toEqual(['someone.elses']);
  });

  test('without the native module nothing runs', async () => {
    mockPhone.isAvailable = false;
    await s.store.addItem(item());
    await drain();
    expect(readCaptureQueue).not.toHaveBeenCalled();
    expect(await s.store.items()).toEqual([item()]);
  });

  test('with nothing waiting the ledger is not read, and many payments are one change', async () => {
    const list = jest.spyOn(s.repo, 'list');
    const inTransaction = jest.spyOn(s.services, 'inTransaction');
    await drain();
    expect(list).not.toHaveBeenCalled();
    expect(inTransaction).not.toHaveBeenCalled();

    await s.store.saveRule(rule());
    post(...Array.from({ length: 10 }, (_, n) => queued({ postedAt: POSTED + n * 20 * MINUTE })));
    const [ledger, captured] = [jest.fn(), jest.fn()];
    s.repo.onChange(ledger);
    s.store.onChange(captured);
    await drain();
    expect(await s.rows()).toHaveLength(10);
    expect(ledger.mock.calls).toEqual([['transactions']]);
    expect(captured.mock.calls).toHaveLength(2); // stored, then decided
  });

  test('a long run lets the app go on in between, and is still one change', async () => {
    await s.store.saveRule(rule());
    post(...Array.from({ length: 10 }, (_, n) => queued({ postedAt: POSTED + n * 20 * MINUTE })));
    let clock = NOW;
    (Date.now as jest.Mock).mockImplementation(() => (clock += 10));
    const ledger = jest.fn();
    s.repo.onChange(ledger);
    let turns = 0;
    const app = setInterval(() => turns++, 0);
    await drain();
    clearInterval(app);
    expect(turns).toBeGreaterThan(5);
    expect(await s.rows()).toHaveLength(10);
    expect(ledger.mock.calls).toEqual([['transactions']]);
  });

  test('a guessed category never becomes the payee\'s default', async () => {
    await s.repo.upsert<Payee>('payees', { id: 'p-hiwa', name: 'Hiwa Market', defaultCategoryId: null });
    const spent = { accountId: 'Wallet', amount: -1_000, categoryId: s.cat('Fuel'), categorySource: 'captured', approved: false, payeeName: 'Hiwa Market' } as const;
    for (const date of ['2026-12-01', '2026-12-02']) await s.services.addTransaction({ ...spent, date });
    await s.store.saveRule(rule());
    const [id] = post(queued());
    await drain();
    expect(await s.stored(id)).toMatchObject({ categoryId: s.cat('Fuel') });
    expect(await s.repo.get<Payee>('payees', 'p-hiwa')).toMatchObject({ defaultCategoryId: null });
  });
});

test('loadContext gives what the decision needs', async () => {
  await s.store.saveRule(rule());
  await s.store.addItem(item());
  const t: Transaction = await s.services.addTransaction({ accountId: 'Card', date: DATE, amount: -1_000 });
  const ctx = await loadContext(s.target);
  expect(ctx).toMatchObject({ rules: [rule()], damagedRules: [], names: [], items: [item()], transactions: [t], schedules: [] });
  expect(ctx.apps).toHaveLength(2);
  expect(ctx.accounts).toHaveLength(4);
  expect(ctx.payees).toHaveLength(1);
  expect(ctx.categories.length).toBeGreaterThan(3);
});
