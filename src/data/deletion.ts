import { groupBy, inChunks, type Payment, paymentsOf } from '../domain/many';
import { parseReceipts, readReceipt, type Receipt, RECEIPT_LIMIT } from '../domain/receipts';
import type { Account, BudgetSetting, Category, Subtransaction, Transaction } from '../domain/types';
import { removeReceiptsOf } from './receiptServices';
import { ID_WRITE, Overtaken, type Repository, ROW_WRITE } from './repository';
import { editable, isWritten, must } from './serviceUtils';

// Deleting a payment, and bringing back exactly what that took away.

/** What the deletion of one payment took away, as it was just before: only rows that were live then. */
export type Deletion = {
  transactions: Transaction[];
  subtransactions: Subtransaction[];
  /** The rows of the photos. */
  receipts: BudgetSetting[];
  /** The accounts and categories of the payment that were there. */
  accounts: Account[];
  categories: Category[];
  /** Web only, set by an undo that failed at the photos: the rest is back, and belongs to the owner again. */
  isMoneyBack?: boolean;
  /** Web only: the server was gone before it could say whether the payment is deleted, or another device was faster every time. */
  isUnsure?: true;
};

/** The payment can't come back, whatever is tried again. The message is for the owner. */
export class UndoRefused extends Error {}
/** Web only: the money is back, and undoing again brings the photos. */
export const NOT_ITS_PHOTOS = 'The payment is back, but not its photos.';
/** The same for many payments. */
export const NOT_THEIR_PHOTOS = 'The payments are back, but not all of their photos.';

export const RECONCILED = "This transaction is reconciled, so it can't be changed or deleted here. Your reconciled balance would no longer match.";

/** What the budget has, read once for all the payments of an action. */
export type Known = { accounts: Account[]; categories: Category[] };
export const readKnown = async (tx: Repository): Promise<Known> => ({
  accounts: await tx.list<Account>('accounts'),
  categories: await tx.list<Category>('categories'),
});

/** The payments that these rows belong to, as they are now, in the same order. Rows that are gone are left out. */
export async function readPayments(tx: Repository, ids: string[]): Promise<Payment[]> {
  const byId = new Map((await tx.listIn<Transaction>('transactions', 'id', ids)).map((t) => [t.id, t]));
  const rows = [...new Set(ids)].flatMap((id) => byId.get(id) ?? []);
  const peers = rows.flatMap((t) => (t.transferPeerId && !byId.has(t.transferPeerId) ? [t.transferPeerId] : []));
  for (const t of await tx.listIn<Transaction>('transactions', 'id', peers)) byId.set(t.id, t);
  return paymentsOf(rows, byId);
}

/**
 * Soft-deletes whole payments, with their parts and photos, in the caller's transaction. On the web they are at most ID_WRITE rows; the
 * first write takes the payments away, both legs of a transfer at once, and nothing after it can fail the deletion: parts and photos of a
 * deleted payment count nowhere.
 */
export async function removePayments(tx: Repository, payments: Payment[], known: Known, { keepsPhotos = false } = {}): Promise<Deletion[]> {
  const ids = payments.flat().map((t) => t.id);
  const parts = await tx.listIn<Subtransaction>('subtransactions', 'transactionId', ids);
  const partsOf = groupBy(parts, (s) => s.transactionId);
  const deletions = (photos: BudgetSetting[]) => {
    const photosOf = groupBy(photos, (r) => readReceipt(r)?.receipt.transactionId);
    return payments.map((transactions) =>
      deletionOf(transactions, transactions.flatMap((t) => partsOf.get(t.id) ?? []), transactions.flatMap((t) => photosOf.get(t.id) ?? []), known),
    );
  };
  const isKnown = await isWritten(tx, 'transactions', () => tx.softDeleteMany('transactions', ids));
  if (!isKnown) return deletions([]).map((d) => ({ ...d, isUnsure: true }));
  try {
    for (const chunk of inChunks(parts, ID_WRITE)) await tx.softDeleteMany('subtransactions', chunk.map((s) => s.id));
  } catch (e) {
    if (!tx.isPiecemeal) throw e;
  }
  return deletions(keepsPhotos ? [] : await removeReceiptsOf(tx, ids));
}

function deletionOf(transactions: Payment, subtransactions: Subtransaction[], receipts: BudgetSetting[], known: Known): Deletion {
  const categoryIds = [...transactions, ...subtransactions].map((x) => x.categoryId);
  return {
    transactions,
    subtransactions,
    receipts,
    accounts: known.accounts.filter((a) => transactions.some((t) => t.accountId === a.id)),
    categories: known.categories.filter((c) => categoryIds.includes(c.id)),
  };
}

/** Those whose payments are deleted now. */
export async function stillGone(tx: Repository, deletions: Deletion[]): Promise<Deletion[]> {
  const live = new Set((await tx.listIn<Transaction>('transactions', 'id', deletions.flatMap((d) => d.transactions.map((t) => t.id)))).map((t) => t.id));
  return deletions.filter((d) => d.transactions.some((t) => !live.has(t.id))).map(({ isUnsure: _u, ...d }) => d);
}

/** removePayments for one payment, named by one of its rows. */
export async function removeTransaction(tx: Repository, id: string, { force = false, keepsPhotos = false } = {}): Promise<Deletion> {
  const t = await must<Transaction>(tx, 'transactions', id, 'Transaction');
  const peer = t.transferPeerId ? await tx.get<Transaction>('transactions', t.transferPeerId) : null;
  if ((t.cleared === 'reconciled' || peer?.cleared === 'reconciled') && !force) throw new Error(RECONCILED);
  return (await removePayments(tx, [peer ? [t, peer] : [t]], await readKnown(tx), { keepsPhotos }))[0];
}

export const CHANGED = 'changed meanwhile.';

const isSameMoney = (a: Transaction, b: Transaction) =>
  a.accountId === b.accountId && a.amount === b.amount && a.amountIqd === b.amountIqd && a.kind === b.kind && a.transferPeerId === b.transferPeerId;
/** The category can be another: what adds up stays so. */
const isSamePart = (a: Subtransaction, b: Subtransaction) =>
  a.transactionId === b.transactionId && a.amount === b.amount && a.amountIqd === b.amountIqd;

/** Why something that the rows to be written need is gone since, or null. */
function missingNeed(now: Known, d: Deletion, missing: Transaction[], missingParts: Subtransaction[]): string | null {
  const accountIds = missing.map((t) => t.accountId);
  const categoryIds = [...missing, ...missingParts].map((r) => r.categoryId);
  for (const was of d.accounts.filter((a) => accountIds.includes(a.id))) {
    const account = now.accounts.find((a) => a.id === was.id);
    if (!account) return `${was.name} was deleted.`;
    if (account.closed && !was.closed) return `${account.name} is closed now.`;
  }
  const gone = d.categories.find((c) => categoryIds.includes(c.id) && !now.categories.some((x) => x.id === c.id));
  return gone ? `its category ${gone.name} was deleted.` : null;
}

/** What came back of many payments. `why` ends a sentence that says how many can't. */
export type Undone = { back: number; cant: { why: string; count: number }[] };
export function countUndone(back: number, reasons: string[]): Undone {
  return { back, cant: [...groupBy(reasons, (r) => r)].map(([why, all]) => ({ why, count: all.length })) };
}

/**
 * Writes back what `removePayments` took away, with new times, so that it wins over the deletion on every device; each payment whole or not
 * at all. Returns those that can't come back, with the reason. Rows that are there again already stay as they are, so it can be tried
 * again. Such a row can also come from another device that edited the payment before it heard of the deletion, as one part of a split:
 * with the same amounts the rest is added to it. On the web the parts come before the payment, for the payment is one write, both legs of
 * a transfer too: it is there whole or not at all. When another device was faster at one of the rows, all is looked at again.
 */
async function bringBack(tx: Repository, deletions: Deletion[], tries = 3): Promise<Map<Deletion, string>> {
  try {
    return await bringBackOnce(tx, deletions);
  } catch (e) {
    if (!(e instanceof Overtaken) || tries === 1) throw e;
    return bringBack(tx, deletions, tries - 1);
  }
}

async function bringBackOnce(tx: Repository, deletions: Deletion[]): Promise<Map<Deletion, string>> {
  const reasons = new Map<Deletion, string>();
  const waiting = deletions.filter((d) => !d.isMoneyBack);
  if (!waiting.length) return reasons;
  const now = await readKnown(tx);
  for (const chunk of inChunks(waiting, ROW_WRITE, (d) => d.transactions.length)) {
    // Read just before they are written, for another device can have entered one of them again.
    const ids = chunk.flatMap((d) => d.transactions.map((t) => t.id));
    const liveRows = new Map((await tx.listIn<Transaction>('transactions', 'id', ids)).map((t) => [t.id, t]));
    const liveParts = groupBy(await tx.listIn<Subtransaction>('subtransactions', 'transactionId', ids), (s) => s.transactionId);
    const rows: Transaction[] = [];
    const newParts: Subtransaction[] = [];
    for (const d of chunk) {
      const parts = d.transactions.flatMap((t) => liveParts.get(t.id) ?? []);
      const isAsBefore =
        d.transactions.every((t) => !liveRows.has(t.id) || isSameMoney(liveRows.get(t.id)!, t)) &&
        parts.every((p) => d.subtransactions.some((s) => s.id === p.id && isSamePart(s, p)));
      const missing = d.transactions.filter((t) => !liveRows.has(t.id));
      const missingParts = d.subtransactions.filter((s) => !parts.some((p) => p.id === s.id));
      const why = isAsBefore ? missingNeed(now, d, missing, missingParts) : CHANGED;
      if (why) reasons.set(d, why);
      else {
        rows.push(...missing);
        newParts.push(...missingParts);
      }
    }
    for (const parts of inChunks(newParts, ROW_WRITE)) await tx.upsertMany<Subtransaction>('subtransactions', parts.map((s) => editable(s)));
    await tx.upsertMany<Transaction>('transactions', rows.map((t) => editable(t)));
  }
  return reasons;
}

/** Throws UndoRefused when the payment, or the rest of its photos, can't come back. Another error means that it can be tried again. */
export async function restoreDeletion(tx: Repository, d: Deletion): Promise<void> {
  const why = (await bringBack(tx, [d])).get(d);
  if (why === CHANGED) throw new UndoRefused('This payment was changed meanwhile, so it is left as it is.');
  if (why) throw new UndoRefused(`This payment can't be brought back: ${why}`);
  const refused = await photosBack(tx, [d], NOT_ITS_PHOTOS);
  if (refused.length) throw new UndoRefused(refused[0]);
}

/** The payments that can come back do. Throws when it was cut off, and can then be called again. */
export async function restoreDeletions(tx: Repository, deletions: Deletion[]): Promise<Undone> {
  const reasons = await bringBack(tx, deletions);
  const isBack = (d: Deletion) => !reasons.has(d);
  // Photos that can't come back any more were lost with a later change of the payment by the owner: nothing to say here.
  await photosBack(tx, deletions.filter(isBack), NOT_THEIR_PHOTOS);
  return countUndone(deletions.filter(isBack).length, deletions.flatMap((d) => reasons.get(d)?.replace(/^its /, 'their ') ?? []));
}

/** Returns, for each payment whose photos can't come back any more, why. */
async function photosBack(tx: Repository, deletions: Deletion[], failure: string): Promise<string[]> {
  const refused: string[] = [];
  const withPhotos = deletions.filter((d) => d.receipts.length);
  if (!withPhotos.length) return refused;
  try {
    const photos = parseReceipts(await tx.list<BudgetSetting>('budget_settings'));
    const there = new Set(photos.map((p) => p.id));
    // Only when this is tried again: since then the owner can have changed the payment.
    const again = withPhotos.filter((d) => d.isMoneyBack).flatMap((d) => d.transactions.map((t) => t.id));
    const live = new Set((await tx.listIn<Transaction>('transactions', 'id', again)).map((t) => t.id));
    const gone = withPhotos.flatMap((d) => {
      const rows = d.receipts.filter((r) => !there.has(readReceipt(r)?.receipt.id ?? ''));
      const why = d.isMoneyBack ? photoRefusal(rows, photos, live) : null;
      if (why) refused.push(why);
      return why ? [] : rows;
    });
    for (const chunk of inChunks(gone, ROW_WRITE)) await tx.upsertMany<BudgetSetting>('budget_settings', chunk.map((r) => editable(r)));
  } catch (e) {
    if (!tx.isPiecemeal) throw e;
    for (const d of deletions) d.isMoneyBack = true;
    throw new Error(failure);
  }
  return refused;
}

function photoRefusal(gone: BudgetSetting[], photos: Receipt[], live: ReadonlySet<string>): string | null {
  const payments = gone.map((r) => readReceipt(r)?.receipt.transactionId);
  for (const id of new Set(payments)) {
    if (!id || !live.has(id)) return 'The payment was deleted again, and its photos with it.';
    if (photos.filter((p) => p.transactionId === id).length + payments.filter((p) => p === id).length > RECEIPT_LIMIT)
      return 'The payment has other photos now, so the deleted ones stay deleted.';
  }
  return null;
}
