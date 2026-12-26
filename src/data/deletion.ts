import { parseReceipts, readReceipt, RECEIPT_LIMIT } from '../domain/receipts';
import type { Account, BudgetSetting, Category, Subtransaction, Transaction } from '../domain/types';
import { removeReceiptsOf } from './receiptServices';
import type { Repository } from './repository';
import { editable, must } from './serviceUtils';

// Deleting a payment, and bringing back exactly what that took away.

/** What one deletion took away, as it was just before: only rows that were live then. */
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
};

/** The payment can't come back, whatever is tried again. The message is for the owner. */
export class UndoRefused extends Error {}
/** Web only: the money is back, and undoing again brings the photos. */
export const NOT_ITS_PHOTOS = 'The payment is back, but not its photos.';

export const RECONCILED = "This transaction is reconciled, so it can't be changed or deleted here. Your reconciled balance would no longer match.";

/**
 * Soft-deletes the row, its transfer peer, their parts and photos, in the caller's transaction. On the web the first write takes the
 * payment away, both legs at once, and nothing after it can fail the deletion: parts and photos of a deleted payment count nowhere.
 */
export async function removeTransaction(tx: Repository, id: string, { force = false, keepsPhotos = false } = {}): Promise<Deletion> {
  const t = await must<Transaction>(tx, 'transactions', id, 'Transaction');
  const peer = t.transferPeerId ? await tx.get<Transaction>('transactions', t.transferPeerId) : null;
  if ((t.cleared === 'reconciled' || peer?.cleared === 'reconciled') && !force) throw new Error(RECONCILED);
  const transactions = peer ? [t, peer] : [t];
  const ids = transactions.map((x) => x.id);
  const subtransactions: Subtransaction[] = [];
  for (const transactionId of ids) subtransactions.push(...(await tx.list<Subtransaction>('subtransactions', { transactionId })));
  const accountIds = transactions.map((x) => x.accountId);
  const categoryIds = [...transactions, ...subtransactions].map((x) => x.categoryId);
  const accounts = (await tx.list<Account>('accounts')).filter((a) => accountIds.includes(a.id));
  const categories = (await tx.list<Category>('categories')).filter((c) => categoryIds.includes(c.id));

  await tx.softDeleteMany('transactions', ids);
  try {
    await tx.softDeleteMany('subtransactions', subtransactions.map((s) => s.id));
  } catch (e) {
    if (!tx.isPiecemeal) throw e;
  }
  const receipts = keepsPhotos ? [] : await removeReceiptsOf(tx, ids);
  return { transactions, subtransactions, receipts, accounts, categories };
}

const cant = (why: string) => new UndoRefused(`This payment can't be brought back: ${why}`);
const CHANGED = 'This payment was changed on another device meanwhile, so it is left as it is there.';

const isSameMoney = (a: Transaction, b: Transaction) =>
  a.accountId === b.accountId && a.amount === b.amount && a.amountIqd === b.amountIqd && a.kind === b.kind && a.transferPeerId === b.transferPeerId;
/** The category can be another: what adds up stays so. */
const isSamePart = (a: Subtransaction, b: Subtransaction) =>
  a.transactionId === b.transactionId && a.amount === b.amount && a.amountIqd === b.amountIqd;

/** Throws UndoRefused when something that the rows to be written need is gone since. */
async function checkNeeds(tx: Repository, d: Deletion, missing: Transaction[], missingParts: Subtransaction[]): Promise<void> {
  const accountIds = missing.map((t) => t.accountId);
  const categoryIds = [...missing, ...missingParts].map((r) => r.categoryId);
  for (const was of d.accounts.filter((a) => accountIds.includes(a.id))) {
    const now = await tx.get<Account>('accounts', was.id);
    if (!now) throw cant(`${was.name} was deleted.`);
    if (now.closed && !was.closed) throw cant(`${now.name} is closed now.`);
  }
  for (const was of d.categories.filter((c) => categoryIds.includes(c.id)))
    if (!(await tx.get<Category>('categories', was.id))) throw cant(`its category ${was.name} was deleted.`);
}

/**
 * Writes back what `removeTransaction` took away, with new times, so that it wins over the deletion on every device. Rows that are
 * there again already stay as they are, so it can be tried again. Such a row can also come from another device that edited the payment
 * before it heard of the deletion, as one part of a split: with the same amounts the rest is added to it. On the web the parts come before the payment, for the payment is one
 * write, both legs of a transfer too: it is there whole or not at all.
 */
export async function restoreDeletion(tx: Repository, d: Deletion): Promise<void> {
  if (!d.isMoneyBack) await restoreMoney(tx, d);
  try {
    await restorePhotos(tx, d);
  } catch (e) {
    if (e instanceof UndoRefused || !tx.isPiecemeal) throw e;
    d.isMoneyBack = true;
    throw new Error(NOT_ITS_PHOTOS);
  }
}

async function restoreMoney(tx: Repository, d: Deletion): Promise<void> {
  const live = (await Promise.all(d.transactions.map((t) => tx.get<Transaction>('transactions', t.id)))).filter((t) => t !== null);
  const missing = d.transactions.filter((t) => !live.some((l) => l.id === t.id));
  const parts: Subtransaction[] = [];
  for (const t of d.transactions) parts.push(...(await tx.list<Subtransaction>('subtransactions', { transactionId: t.id })));
  const isAsBefore =
    live.every((l) => isSameMoney(l, d.transactions.find((t) => t.id === l.id)!)) &&
    parts.every((p) => d.subtransactions.some((s) => s.id === p.id && isSamePart(s, p)));
  if (!isAsBefore) throw new UndoRefused(CHANGED);
  const missingParts = d.subtransactions.filter((s) => !parts.some((p) => p.id === s.id));
  await checkNeeds(tx, d, missing, missingParts);
  await tx.upsertMany<Subtransaction>('subtransactions', missingParts.map((s) => editable(s)));
  await tx.upsertMany<Transaction>('transactions', missing.map((t) => editable(t)));
}

async function restorePhotos(tx: Repository, d: Deletion): Promise<void> {
  if (!d.receipts.length) return;
  const photos = parseReceipts(await tx.list<BudgetSetting>('budget_settings'));
  const gone = d.receipts.filter((r) => !photos.some((p) => p.id === readReceipt(r)?.receipt.id));
  // Only when this is tried again: since then the owner can have changed the payment.
  if (d.isMoneyBack)
    for (const id of new Set(gone.map((r) => readReceipt(r)?.receipt.transactionId))) {
      if (!id || !(await tx.get<Transaction>('transactions', id))) throw new UndoRefused('The payment was deleted again, and its photos with it.');
      const count = photos.filter((p) => p.transactionId === id).length + gone.filter((r) => readReceipt(r)?.receipt.transactionId === id).length;
      if (count > RECEIPT_LIMIT) throw new UndoRefused('The payment has other photos now, so the deleted ones stay deleted.');
    }
  await tx.upsertMany<BudgetSetting>('budget_settings', gone.map((r) => editable(r)));
}
