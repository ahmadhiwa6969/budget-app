import { captureStore, TransactionLost } from '../../data/captureStore';
import type { Repository } from '../../data/repository';
import { readRows } from '../../data/sqliteRepository';
import { decide } from '../../domain/capture/decide';
import type { CaptureContext, CaptureEntry, CaptureItem } from '../../domain/capture/types';
import type { Account, Category, Payee, ScheduledTransaction, Transaction } from '../../domain/types';
import { uuidv5 } from '../../domain/uuid5';
import { ackCaptureQueue, captureAvailable, type QueuedNotification, readCaptureQueue } from '../../platform/notificationCapture';
import { captureGeneration, isClearingCapture } from './clear';
import { CaptureStopped, type CaptureStep, type CaptureTarget, captureTransaction, safeMessage } from './transaction';

export type { CaptureTarget } from './transaction';

const CAPTURE_NAMESPACE = '5d0c7a52-93d4-4c1b-9e0e-7f4b1a6c2d38';

/** The same post always gets the same id, which is also the id of the row that it becomes. */
const itemId = (budgetId: string, { pkg, key, when, text }: QueuedNotification) =>
  uuidv5(`${budgetId}|${pkg}|${key}|${when}|${text}`, CAPTURE_NAMESPACE);

/** The id of the other leg of the transfer that a message becomes. */
export const otherLegId = (id: string) => uuidv5(`${id}|to`, CAPTURE_NAMESPACE);

/** Budgets whose ledger is up to date, so that a payment entered on another device is seen. */
const upToDate = new WeakSet<Repository>();

/** Until this session's first sync has ended, messages are only stored: see data.tsx. */
export function allowDeciding(repo: Repository, isAllowed: boolean): void {
  if (isAllowed) upToDate.add(repo);
  else upToDate.delete(repo);
}

// ---------- Context ----------

async function readContext(repo: Repository, store: Omit<CaptureStep['store'], 'attempt' | 'askAgain'>): Promise<CaptureContext> {
  return {
    apps: await store.apps(),
    // Before the rules: one that is taught again meanwhile must not be missing from both.
    damagedRules: await store.damagedRules(),
    rules: await store.rules(),
    names: await store.names(),
    items: await store.items(),
    accounts: await repo.list<Account>('accounts'),
    transactions: await repo.list<Transaction>('transactions'),
    schedules: await repo.list<ScheduledTransaction>('scheduled_transactions'),
    payees: await repo.list<Payee>('payees'),
    categories: await repo.list<Category>('categories'),
  };
}

/** Everything a decision looks at. */
export const loadContext = (t: CaptureTarget): Promise<CaptureContext> => readContext(t.repo, captureStore(t.db));

// ---------- One run ----------

/** How long a run may keep the app from drawing and hearing touches. */
const SLICE_MS = 30;

/** A pause that lets the app go on, once a slice is used up. The device's database calls block everything else. */
function pacer(): () => Promise<void> {
  let since = Date.now();
  return async () => {
    if (Date.now() - since < SLICE_MS) return;
    await new Promise((r) => setTimeout(r, 0));
    since = Date.now();
  };
}

/** Moves the phone's queue into the database, then removes from the phone what is stored. */
async function storeQueue(t: CaptureTarget, generation: number): Promise<void> {
  const queue = await readCaptureQueue();
  if (queue.length === 0) return;
  const stored = await captureTransaction(t, generation, async ({ store }) => {
    // Another app's messages were not left for this budget: a sign-out may have failed to empty the phone.
    const chosen = new Set((await store.apps()).map((a) => a.pkg));
    const mine = queue.filter((q) => chosen.has(q.pkg));
    const pause = pacer();
    for (const q of mine) {
      await pause();
      await store.addItem({
        id: itemId(t.budgetId, q),
        pkg: q.pkg,
        postedAt: q.postedAt,
        text: q.text,
        status: 'waiting',
        reason: null,
        detail: null,
        signedAmount: null,
        currency: null,
        transactionId: null,
        keepBoth: false,
      });
    }
    return mine.map((q) => q.seq);
  });
  await ackCaptureQueue(stored);
}

/** Erases what is past its time, and the text of entered messages whose row is approved or deleted. */
async function purge(t: CaptureTarget): Promise<void> {
  const store = captureStore(t.db);
  const entered = (await store.items()).filter((i) => i.status === 'entered' && i.text !== null && i.transactionId !== null);
  const rows = new Map((await readRows(t.db, 'transactions', entered.map((i) => i.transactionId!))).map((r) => [r.id, r]));
  const decided = entered.filter((i) => {
    const row = rows.get(i.transactionId);
    return row !== undefined && (row.deleted || row.approved);
  });
  await store.purge(Date.now(), new Set(decided.map((i) => i.id)));
}

/** Writes the payment, unapproved. The row in the account of the message's own app gets the id of the item. */
async function enter({ write }: CaptureStep, id: string, e: CaptureEntry, ctx: CaptureContext): Promise<Transaction[]> {
  const common = { date: e.date, time: e.time, approved: false, categorySource: 'captured' } as const;
  if (e.otherAccountId === null) {
    const payeeName = ctx.payees.find((p) => p.id === e.payeeId)?.name ?? null;
    return [await write.addTransaction({ ...common, id, accountId: e.accountId, amount: e.signedAmount, payeeName, categoryId: e.categoryId })];
  }
  const isOut = e.signedAmount < 0;
  return write.addTransfer({
    ...common,
    id: isOut ? id : otherLegId(id),
    peerId: isOut ? otherLegId(id) : id,
    fromAccountId: isOut ? e.accountId : e.otherAccountId,
    toAccountId: isOut ? e.otherAccountId : e.accountId,
    amount: Math.abs(e.signedAmount),
  });
}

/** What an item becomes when the row with its id is there already, whoever wrote or deleted it. */
export async function enteredAs({ repo }: CaptureStep, id: string): Promise<Partial<CaptureItem> | null> {
  const row = await repo.getIncludingDeleted<Transaction>('transactions', id);
  if (!row) return null;
  const currency = (await repo.getIncludingDeleted<Account>('accounts', row.accountId))?.currency;
  const isKnown = currency === 'IQD' || currency === 'USD';
  return {
    status: 'entered',
    transactionId: id,
    reason: null,
    detail: null,
    ...(isKnown ? { signedAmount: row.amount, currency } : {}),
  };
}

/** Decides every waiting message, oldest first, each knowing what the ones before it became. */
async function decideWaiting(t: CaptureTarget, generation: number): Promise<void> {
  const isWaiting = (i: CaptureItem) => i.status === 'waiting';
  // Usually nothing waits, and then the ledger is not read.
  if (!(await captureStore(t.db).items()).some(isWaiting)) return;
  await captureTransaction(t, generation, async (step) => {
    const ctx = await readContext(step.repo, step.store);
    const waiting = ctx.items.filter(isWaiting);
    const written = await step.repo.existingIds('transactions', waiting.map((i) => i.id));
    const pause = pacer();
    for (const item of waiting) {
      await pause();
      if (captureGeneration() !== generation) throw new CaptureStopped();
      const settle = async (patch: Partial<CaptureItem>) => {
        await step.store.updateItem(item.id, patch);
        Object.assign(item, patch);
      };
      const existing = written.has(item.id) ? await enteredAs(step, item.id) : null;
      if (existing) {
        await settle(existing);
        continue;
      }
      const decision = decide(item, ctx);
      if (decision.kind === 'done') {
        await settle({ status: 'done', transactionId: decision.transactionId, text: null, reason: null, detail: null });
      } else if (decision.kind === 'check') {
        const { reason, signedAmount, currency } = decision;
        await settle({ status: 'check', reason, signedAmount, currency, detail: null });
      } else {
        const { signedAmount, currency } = decision.entry;
        try {
          const rows = await step.store.attempt(() => enter(step, item.id, decision.entry, ctx));
          ctx.transactions.push(...rows);
          await settle({ status: 'entered', transactionId: item.id, signedAmount, currency, reason: null, detail: null });
        } catch (e) {
          if (e instanceof TransactionLost) throw e;
          await settle({ status: 'check', reason: 'failed', detail: safeMessage(e), signedAmount, currency });
        }
      }
    }
  });
}

async function runOnce(t: CaptureTarget): Promise<void> {
  if (isClearingCapture()) return;
  const generation = captureGeneration();
  const steps: [(t: CaptureTarget, generation: number) => Promise<void>, string][] = [
    [storeQueue, 'New captured payments could not be stored.'],
    [purge, 'Old captured payments could not be erased.'],
    [decideWaiting, 'Captured payments could not be entered.'],
  ];
  for (const [step, warning] of steps) {
    // After a clear the database may be closed.
    if (captureGeneration() !== generation) return;
    if (step === decideWaiting && !upToDate.has(t.repo)) return;
    try {
      await step(t, generation);
    } catch (e) {
      if (e instanceof CaptureStopped || captureGeneration() !== generation) return;
      console.warn(warning);
    }
  }
}

type Run = { done: Promise<void>; again: boolean };
const runs = new WeakMap<object, Run>();

/**
 * Stores the messages waiting on the phone and decides each one: an unapproved transaction, or a question. Never
 * throws. Callers share one run per database; a call made during a run repeats it once, so nothing is left behind.
 */
export function drainCaptures(t: CaptureTarget): Promise<void> {
  if (!captureAvailable) return Promise.resolve();
  const running = runs.get(t.db);
  if (running) {
    running.again = true;
    return running.done;
  }
  const run: Run = { done: Promise.resolve(), again: false };
  runs.set(t.db, run);
  run.done = (async () => {
    try {
      do {
        run.again = false;
        await runOnce(t);
      } while (run.again);
    } finally {
      runs.delete(t.db);
    }
  })();
  return run.done;
}
