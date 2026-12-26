import { uuidv7 } from 'uuidv7';
import { captureStore } from '../../data/captureStore';
import { type Deletion, RECONCILED } from '../../data/services';
import { must } from '../../data/serviceUtils';
import type { Db } from '../../data/sqliteRepository';
import { type PossibleDuplicate, isMove, possibleDuplicates, postedDate, repeatedRow } from '../../domain/capture/decide';
import { otherLegId } from '../../domain/capture/ids';
import { captureTokens, findAmounts, nameKey, nameText, readAmount, shapeOf } from '../../domain/capture/text';
import { canTeachAmount } from '../../domain/capture/words';
import type { AmountOption, AmountToken, CaptureAction, CaptureApp, CaptureCurrency, CaptureItem, CaptureRule, NameRange, Reading } from '../../domain/capture/types';
import type { Account, Transaction } from '../../domain/types';
import { captureStatus, enableCapture } from '../../platform/notificationCapture';
import { captureGeneration, eraseCapture, isClearingCapture } from './clear';
import { drainCaptures, enteredAs } from './drain';
import { type CaptureStep, type CaptureTarget, captureTransaction } from './transaction';

// What the owner can do with a captured message. Each action is one transaction over the ledger and the message, and
// does nothing when the message is already settled, so a second tap or a retry never writes twice.

/** The check form as saved. `amount` is positive, in minor units of the account's currency. */
export type CaptureForm = {
  action: CaptureAction;
  amountIndex: number;
  reading: Reading;
  amount: number;
  name: NameRange | null;
  payeeName: string;
  accountId: string;
  otherAccountId: string | null;
  categoryId: string | null;
  date: string;
};

export const GONE = 'This message is no longer here.';

/** A message that needs nothing more. Its text has no use left. */
const SETTLED = { text: null, reason: null, detail: null } as const;
/** Settled without a payment. */
const DROPPED = { ...SETTLED, status: 'done', transactionId: null, signedAmount: null, currency: null } as const;

/** Runs `act` on a message that is still open. False when it was settled before. */
function onOpenItem(t: CaptureTarget, itemId: string, act: (step: CaptureStep, item: CaptureItem) => Promise<void>): Promise<boolean> {
  return captureTransaction(t, captureGeneration(), async (step) => {
    const item = await step.store.item(itemId);
    if (!item) throw new Error(GONE);
    if (item.status !== 'waiting' && item.status !== 'check') return false;
    await act(step, item);
    return true;
  });
}

/** An account that a captured payment in this currency can go to. */
async function accountFor(step: CaptureStep, id: string | null, currency: CaptureCurrency | null): Promise<Account & { currency: CaptureCurrency }> {
  const a = await must<Account>(step.repo, 'accounts', id ?? '', 'Account');
  if (a.closed) throw new Error(`${a.name} is closed. Reopen it or pick another account.`);
  if (a.type === 'liability') throw new Error('Pick a cash, card or wallet account.');
  if (currency !== null && a.currency !== currency) throw new Error(`This message is in ${currency}. Pick an account in ${currency}.`);
  if (a.currency !== 'IQD' && a.currency !== 'USD') throw new Error('Pick an account in IQD or USD.');
  return { ...a, currency: a.currency };
}

/** The accounts that the message's app was given. */
async function appAccounts({ store }: CaptureStep, pkg: string): Promise<{ IQD: string | null; USD: string | null }> {
  const app = (await store.apps()).find((a) => a.pkg === pkg);
  return { IQD: app?.iqdAccountId ?? null, USD: app?.usdAccountId ?? null };
}

/** Of a row, or either leg of a transfer, the one in the account of the message's app; null when neither is. */
async function rowOfApp(step: CaptureStep, pkg: string, row: Transaction): Promise<Transaction | null> {
  const { IQD, USD } = await appAccounts(step, pkg);
  const peer = row.transferPeerId === null ? null : await step.repo.get<Transaction>('transactions', row.transferPeerId);
  return [row, peer].find((r) => r && (r.accountId === IQD || r.accountId === USD)) ?? null;
}

// ---------- Save ----------

/** The readings of this amount in this currency. */
function readingsOf(token: AmountToken, currency: CaptureCurrency): AmountOption[] {
  if (token.currency === null) return readAmount(token.number, currency).options;
  return token.currency === currency ? token.options : [];
}

/**
 * Whether the message says this amount at this place and nowhere else, and it can be nothing but the payment. A wrong
 * place would be entered without a question from then on, so in any doubt Budget asks again.
 */
function saysPayment(text: string, f: CaptureForm, currency: CaptureCurrency): boolean {
  const places = findAmounts(text).map((t) => readingsOf(t, currency).filter((o) => o.minor === f.amount));
  if (places.filter((p) => p.length > 0).length !== 1) return false;
  return !!places[f.amountIndex]?.some((o) => o.reading === f.reading) && canTeachAmount(text, f.amountIndex);
}

/** A move and "Not a payment" are taught by their exact wording only: decide() asks about any other rule for them. */
const taughtName = (f: CaptureForm) => (isMove(f.action) || f.action === 'ignore' ? null : f.name);

/** Whether Save teaches this wording. `currency` is the one of the account. */
export function teachesWording(text: string, f: CaptureForm, currency: CaptureCurrency): boolean {
  return captureTokens(text).length > 0 && (f.action === 'ignore' || saysPayment(text, f, currency));
}

/** The rule that Save teaches: the wording of the message and what the owner said it means. Null when it teaches none. */
export function ruleOf(
  { pkg, text }: Pick<CaptureItem, 'pkg' | 'text'>,
  f: CaptureForm,
  currency: CaptureCurrency,
  payeeId: string | null,
): Omit<CaptureRule, 'id'> | null {
  if (!teachesWording(text ?? '', f, currency)) return null;
  const name = taughtName(f);
  return {
    pkg,
    shape: shapeOf(captureTokens(text ?? ''), name),
    action: f.action,
    amountIndex: findAmounts(text ?? '')[f.amountIndex] ? f.amountIndex : 0,
    currency,
    reading: f.reading,
    payeeId: name ? null : payeeId,
    otherAccountId: isMove(f.action) ? f.otherAccountId : null,
  };
}

async function writePayment(step: CaptureStep, item: CaptureItem, f: CaptureForm, currency: CaptureCurrency | null): Promise<Transaction> {
  if (!Number.isSafeInteger(f.amount) || f.amount <= 0) throw new Error('Amount must be more than 0');
  const account = await accountFor(step, f.accountId, currency);
  const posted = postedDate(item.postedAt);
  // Of another day, the time of the message would be wrong.
  const common = { date: f.date, time: f.date === posted.date ? posted.time : null, approved: true, categorySource: 'captured' } as const;
  if (isMove(f.action)) {
    const other = await accountFor(step, f.otherAccountId, account.currency);
    const isOut = f.action === 'move_out';
    await step.write.addTransfer({
      ...common,
      id: isOut ? item.id : otherLegId(item.id),
      peerId: isOut ? otherLegId(item.id) : item.id,
      fromAccountId: isOut ? account.id : other.id,
      toAccountId: isOut ? other.id : account.id,
      amount: f.amount,
    });
  } else {
    await step.write.addTransaction({
      ...common,
      id: item.id,
      accountId: account.id,
      amount: f.action === 'spent' ? -f.amount : f.amount,
      payeeName: f.payeeName,
      categoryId: f.categoryId,
    });
  }
  return must<Transaction>(step.repo, 'transactions', item.id, 'Transaction');
}

/**
 * Enters the payment as the owner reviewed it, so approved, and teaches its wording. "Not a payment" enters nothing.
 * Then the messages that asked only for this wording or name are decided again; this does not wait for that.
 */
export async function saveCapture(t: CaptureTarget, itemId: string, f: CaptureForm): Promise<void> {
  const isIgnored = f.action === 'ignore';
  const name = taughtName(f);
  const isSaved = await onOpenItem(t, itemId, async (step, item) => {
    const existing = await enteredAs(step, item.id);
    if (existing) return step.store.updateItem(item.id, existing);

    const text = item.text ?? '';
    const tokens = captureTokens(text);
    const token = findAmounts(text)[f.amountIndex] as AmountToken | undefined;
    const row = isIgnored ? null : await writePayment(step, item, f, token?.currency ?? null);
    const account = row && (await must<Account>(step.repo, 'accounts', row.accountId, 'Account'));
    const currency = (account?.currency ?? token?.currency ?? 'IQD') as CaptureCurrency;
    await step.store.updateItem(
      item.id,
      row ? { ...SETTLED, status: 'saved', transactionId: row.id, signedAmount: row.amount, currency } : DROPPED,
    );

    const key = name && row?.payeeId ? nameKey(nameText(text, tokens, name)) : '';
    if (key !== '') await step.store.saveName({ key, payeeId: row!.payeeId! });
    const rule = ruleOf(item, f, currency, row?.payeeId ?? null);
    if (rule) await step.store.saveRule({ id: uuidv7(), ...rule });
    await step.store.askAgain(item.pkg);
  });
  if (isSaved) void drainCaptures(t); // never throws
}

// ---------- The other answers; they teach nothing ----------

/** Drops one message. */
export async function removeCapture(t: CaptureTarget, itemId: string): Promise<void> {
  await onOpenItem(t, itemId, ({ store }) => store.updateItem(itemId, DROPPED));
}

/**
 * The payment is there already: as this row, or, without one, as another message of the same app. The item keeps its
 * amount, so that the next repeat asks too, even when no row can be linked.
 */
export async function samePayment(t: CaptureTarget, itemId: string, transactionId: string | null): Promise<void> {
  await onOpenItem(t, itemId, async (step, item) => {
    if (transactionId === null) {
      const repeated = repeatedRow(item, {
        items: await step.store.items(),
        transactions: await step.repo.list<Transaction>('transactions'),
        accounts: await step.repo.list<Account>('accounts'),
      });
      return step.store.updateItem(itemId, { ...SETTLED, status: 'done', transactionId: repeated?.id ?? null });
    }
    const row = await must<Transaction>(step.repo, 'transactions', transactionId, 'Transaction');
    const own = (await rowOfApp(step, item.pkg, row)) ?? row;
    await step.store.updateItem(itemId, { ...SETTLED, status: 'done', transactionId: own.id });
  });
}

/** The payment is the schedule's occurrence due on `dueDate`, as shown to the owner. It is entered on `date`. */
export async function isScheduledBill(t: CaptureTarget, itemId: string, scheduleId: string, date: string, dueDate: string): Promise<void> {
  await onOpenItem(t, itemId, async (step, item) => {
    const row = await step.write.enterBill(scheduleId, dueDate, date);
    const own = await rowOfApp(step, item.pkg, row);
    // For half of a move, the bill would leave this app's own account wrong.
    if (!own) throw new Error('This bill is in another account.');
    await step.store.updateItem(itemId, { ...SETTLED, status: 'saved', transactionId: own.id });
  });
}

/**
 * The plain payment `transactionId` in another account and this message are the two sides of one move. One unapproved
 * transfer takes its place, and every message about it is linked to the row in its own account.
 */
export async function wasAMove(t: CaptureTarget, itemId: string, transactionId: string): Promise<void> {
  await onOpenItem(t, itemId, async (step, item) => {
    const existing = await enteredAs(step, itemId);
    if (existing) return step.store.updateItem(itemId, existing);
    const row = await must<Transaction>(step.repo, 'transactions', transactionId, 'Transaction');
    const theirs = await accountFor(step, row.accountId, null);
    if (item.signedAmount !== null && (item.signedAmount !== -row.amount || item.currency !== theirs.currency))
      throw new Error('This payment has another amount, so it is not the other half of the move.');
    const ownId = (await appAccounts(step, item.pkg))[theirs.currency];
    if (ownId === null) throw new Error(`No account for ${theirs.currency}`);
    const own = await accountFor(step, ownId, theirs.currency);

    const isOut = row.amount > 0;
    const theirLeg = otherLegId(itemId);
    await step.write.replaceWithTransfer(row.id, {
      id: isOut ? itemId : theirLeg,
      peerId: isOut ? theirLeg : itemId,
      fromAccountId: isOut ? own.id : theirs.id,
      toAccountId: isOut ? theirs.id : own.id,
      amount: Math.abs(row.amount),
      date: row.date,
      time: row.time,
      approved: false,
      categorySource: 'captured',
    });
    for (const i of await step.store.items())
      if (i.transactionId === row.id) await step.store.updateItem(i.id, { transactionId: theirLeg });
    await step.store.updateItem(itemId, {
      status: 'entered',
      transactionId: itemId,
      signedAmount: -row.amount,
      currency: theirs.currency,
      reason: null,
      detail: null,
    });
  });
}

/** Why the captured one of a pair can't be removed; null when it can. */
export function whyNotRemoved({ captured, other }: PossibleDuplicate, transactions: Transaction[]): string | null {
  const isMove = captured.transferPeerId !== null;
  if (isMove && (other.transferPeerId === null || other.transferAccountId !== captured.transferAccountId))
    return 'This was entered as a move between two accounts, and the other payment is only one side of it. Delete the other payment instead.';
  const peer = isMove ? transactions.find((t) => t.id === captured.transferPeerId) : undefined;
  return captured.cleared === 'reconciled' || peer?.cleared === 'reconciled' ? RECONCILED : null;
}

/**
 * Deletes the captured one of a pair of possible duplicates. `now` as for possibleDuplicates. Returns what undoes it, the messages too;
 * null when there was nothing left to do.
 */
export async function removeDuplicate(t: CaptureTarget, itemId: string, now: number = Date.now()): Promise<(() => Promise<void>) | null> {
  return captureTransaction(t, captureGeneration(), async ({ repo, write, store }) => {
    const items = await store.items();
    const item = items.find((i) => i.id === itemId);
    if (!item) throw new Error(GONE);
    if (item.status === 'done') return null;
    const rows = await repo.list<Transaction>('transactions');
    const pair = possibleDuplicates(items, rows, now).find((p) => p.itemId === itemId);
    if (!pair) throw new Error('This payment is no longer there twice.');
    const { captured, other } = pair;
    const refusal = whyNotRemoved(pair, rows);
    if (refusal !== null) throw new Error(refusal);
    const deletion = await write.deleteTransaction(captured.id);
    // The payment that stays now stands for these messages, so a later message is not taken for it.
    const stays = new Map([[captured.id, other.id]]);
    if (captured.transferPeerId !== null) stays.set(captured.transferPeerId, other.transferPeerId!);
    const relinked = items.flatMap((was) => {
      const transactionId = was.transactionId === null ? undefined : stays.get(was.transactionId);
      return transactionId === undefined ? [] : [{ was, now: { ...SETTLED, status: 'done', transactionId } as const }];
    });
    for (const { was, now } of relinked) await store.updateItem(was.id, now);
    return () => undoRemoval(t, deletion, relinked);
  });
}

type Relinked = { was: CaptureItem; now: { status: 'done'; transactionId: string } }[];

/** The payment, and the messages that are still as the removal left them: turning capture off erases them, and nothing brings one back. */
function undoRemoval(t: CaptureTarget, deletion: Deletion, relinked: Relinked): Promise<void> {
  return captureTransaction(t, captureGeneration(), async ({ write, store }) => {
    await write.undoDeletion(deletion);
    for (const { was, now } of relinked) {
      const item = await store.item(was.id);
      if (item?.status !== now.status || item.transactionId !== now.transactionId) continue;
      const { status, text, reason, detail, transactionId } = was;
      await store.updateItem(was.id, { status, text, reason, detail, transactionId });
    }
  });
}

/** They are two payments: the pair is not shown again. */
export async function keepBoth(t: CaptureTarget, itemId: string): Promise<void> {
  await captureTransaction(t, captureGeneration(), ({ store }) => store.updateItem(itemId, { keepBoth: true }));
}

const NOT_CLEARED =
  'Payment capture was not turned on, because old messages could not be deleted from this phone. Free up some space, restart the phone and try again.';
const NOT_ON = 'Payment capture could not be turned on. Try again.';

/**
 * Turns capture on for these apps, or changes the apps while it is on. Before the first time everything is erased, so
 * that messages left for an earlier budget never reach this one; when that fails, nothing is turned on.
 */
export async function turnOnCapture(db: Db, apps: CaptureApp[]): Promise<void> {
  const store = captureStore(db);
  let generation = captureGeneration();
  let isOn: boolean;
  try {
    const status = await captureStatus();
    // Without apps, the phone has it on for an earlier budget: this one never turned it on.
    isOn = status.enabled && !status.clearPending && (await store.apps()).length > 0;
  } catch {
    throw new Error(NOT_ON);
  }
  if (!isOn) {
    if (!(await eraseCapture(db))) throw new Error(NOT_CLEARED);
    generation = captureGeneration();
  }
  const failure = new Error(isOn ? 'Your apps could not be changed. Try again.' : NOT_ON);
  try {
    await store.saveApps(apps);
    if (captureGeneration() !== generation) throw failure;
    await enableCapture(apps.map((a) => a.pkg));
  } catch {
    // A write that failed can still have turned it on in the phone's memory. When this fails too, the phone remembers.
    if (!isOn) await eraseCapture(db);
    throw failure;
  }
  // A sign-out or a turn-off that came between must win: the phone may have been emptied before it was enabled.
  const stored = await store.apps().catch(() => []);
  if (isClearingCapture() || stored.length === 0) {
    await eraseCapture(db);
    throw failure;
  }
}

/** Turns capture off and erases everything but the transactions. Throws when a part failed. */
export async function turnOffCapture(db: Db | null): Promise<void> {
  if (!(await eraseCapture(db))) throw new Error('Payment capture could not be turned off completely. Try again.');
}
