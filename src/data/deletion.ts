import { groupBy, type Payment, paymentsOf } from '../domain/many';
import { parseReceipts, readReceipt } from '../domain/receipts';
import type { Account, BudgetSetting, Category, Subtransaction, Transaction } from '../domain/types';
import { removeReceiptsOf } from './receiptServices';
import type { Repository } from './repository';
import { editable, must } from './serviceUtils';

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
};

/** The payment can't come back, whatever is tried again. The message is for the owner. */
export class UndoRefused extends Error {}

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

/** Soft-deletes whole payments, with their parts and photos, in the caller's transaction. */
export async function removePayments(tx: Repository, payments: Payment[], { keepsPhotos = false } = {}): Promise<Deletion[]> {
  const known = await readKnown(tx);
  const ids = payments.flat().map((t) => t.id);
  const parts = await tx.listIn<Subtransaction>('subtransactions', 'transactionId', ids);
  await tx.softDeleteMany('transactions', ids);
  await tx.softDeleteMany('subtransactions', parts.map((s) => s.id));
  const partsOf = groupBy(parts, (s) => s.transactionId);
  const photosOf = groupBy(keepsPhotos ? [] : await removeReceiptsOf(tx, ids), (r) => readReceipt(r)?.receipt.transactionId);
  return payments.map((transactions) =>
    deletionOf(transactions, transactions.flatMap((t) => partsOf.get(t.id) ?? []), transactions.flatMap((t) => photosOf.get(t.id) ?? []), known),
  );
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

/** removePayments for one payment, named by one of its rows. */
export async function removeTransaction(tx: Repository, id: string, { force = false, keepsPhotos = false } = {}): Promise<Deletion> {
  const t = await must<Transaction>(tx, 'transactions', id, 'Transaction');
  const peer = t.transferPeerId ? await tx.get<Transaction>('transactions', t.transferPeerId) : null;
  if ((t.cleared === 'reconciled' || peer?.cleared === 'reconciled') && !force) throw new Error(RECONCILED);
  return (await removePayments(tx, [peer ? [t, peer] : [t]], { keepsPhotos }))[0];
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
 * at all. Returns those that can't come back, with the reason. Rows that are there again already stay as they are. Such a row can come
 * from another device that edited the payment before it heard of the deletion, as one part of a split: with the same amounts the rest is
 * added to it.
 */
async function bringBack(tx: Repository, deletions: Deletion[]): Promise<Map<Deletion, string>> {
  const reasons = new Map<Deletion, string>();
  const now = await readKnown(tx);
  const ids = deletions.flatMap((d) => d.transactions.map((t) => t.id));
  const liveRows = new Map((await tx.listIn<Transaction>('transactions', 'id', ids)).map((t) => [t.id, t]));
  const liveParts = groupBy(await tx.listIn<Subtransaction>('subtransactions', 'transactionId', ids), (s) => s.transactionId);
  const rows: Transaction[] = [];
  const newParts: Subtransaction[] = [];
  const photos: BudgetSetting[] = [];
  const there = new Set(parseReceipts(deletions.some((d) => d.receipts.length) ? await tx.list<BudgetSetting>('budget_settings') : []).map((p) => p.id));
  for (const d of deletions) {
    const parts = d.transactions.flatMap((t) => liveParts.get(t.id) ?? []);
    const isAsBefore =
      d.transactions.every((t) => !liveRows.has(t.id) || isSameMoney(liveRows.get(t.id)!, t)) &&
      parts.every((p) => d.subtransactions.some((s) => s.id === p.id && isSamePart(s, p)));
    const missing = d.transactions.filter((t) => !liveRows.has(t.id));
    const missingParts = d.subtransactions.filter((s) => !parts.some((p) => p.id === s.id));
    const why = isAsBefore ? missingNeed(now, d, missing, missingParts) : CHANGED;
    if (why) {
      reasons.set(d, why);
      continue;
    }
    rows.push(...missing);
    newParts.push(...missingParts);
    photos.push(...d.receipts.filter((r) => !there.has(readReceipt(r)?.receipt.id ?? '')));
  }
  await tx.upsertMany<Transaction>('transactions', rows.map((t) => editable(t)));
  await tx.upsertMany<Subtransaction>('subtransactions', newParts.map((s) => editable(s)));
  await tx.upsertMany<BudgetSetting>('budget_settings', photos.map((r) => editable(r)));
  return reasons;
}

/** Throws UndoRefused when the payment can't come back. */
export async function restoreDeletion(tx: Repository, d: Deletion): Promise<void> {
  const why = (await bringBack(tx, [d])).get(d);
  if (why === CHANGED) throw new UndoRefused('This payment was changed meanwhile, so it is left as it is.');
  if (why) throw new UndoRefused(`This payment can't be brought back: ${why}`);
}

/** The payments that can come back do. */
export async function restoreDeletions(tx: Repository, deletions: Deletion[]): Promise<Undone> {
  const reasons = await bringBack(tx, deletions);
  return countUndone(deletions.length - reasons.size, [...reasons.values()].map((why) => why.replace(/^its /, 'their ')));
}
