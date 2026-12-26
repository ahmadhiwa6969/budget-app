import { budgetSettingId } from '../domain/budgetSettings';
import { inChunks } from '../domain/many';
import { parseReceipts, readReceipt, type Receipt, RECEIPT_LIMIT, RECEIPT_LIMIT_REACHED, RECEIPT_PREFIX, receiptValue } from '../domain/receipts';
import type { BudgetSetting, Transaction } from '../domain/types';
import { NOT_A_PHOTO } from './receiptStore';
import { ID_WRITE, type Repository } from './repository';
import { must, systemCategory } from './serviceUtils';

// The rows of the photos. The pictures themselves are the business of receiptQueue.ts (phone) and receiptsWeb.ts.

export type NewReceipt = Omit<Receipt, 'addedAt'>;

type Row = { row: BudgetSetting; receipt: Receipt };

async function liveRows(tx: Repository): Promise<Row[]> {
  const rows = await tx.list<BudgetSetting>('budget_settings');
  return rows.flatMap((row) => parseReceipts([row]).map((receipt) => ({ row, receipt })));
}

const write = (tx: Repository, { id, key }: Pick<BudgetSetting, 'id' | 'key'>, value: string) =>
  tx.upsert<BudgetSetting>('budget_settings', { id, key, value });

async function removeRows(tx: Repository, rows: Row[]): Promise<void> {
  // Two writes: on the web a cut between them leaves photos that nobody sees, and whose pictures stay.
  const at = new Date().toISOString();
  await tx.upsertMany<BudgetSetting>('budget_settings', rows.map(({ row: { id, key }, receipt }) => ({ id, key, value: receiptValue(receipt, at) })));
  await tx.softDeleteMany('budget_settings', rows.map((r) => r.row.id));
}

/**
 * The photos of payments that are deleted or replaced. Call these last. On the web they never throw, for the rest can't be taken back,
 * and a photo never stands in the way of the money: what fails leaves a photo without its payment, which nobody sees and nothing deletes.
 * In a real transaction an error undoes all of it. SQLite may have ended the transaction itself, and nothing may be written after that.
 */
async function allOf(tx: Repository, transactionIds: string[], change: (found: Row[]) => Promise<unknown>): Promise<BudgetSetting[]> {
  let found: Row[] = [];
  try {
    const wanted = new Set(transactionIds);
    found = (await liveRows(tx)).filter((r) => wanted.has(r.receipt.transactionId));
    await change(found);
  } catch (e) {
    if (!tx.isPiecemeal) throw e;
  }
  return found.map((r) => r.row);
}
/** Returns the rows as they were. */
export const removeReceiptsOf = (tx: Repository, transactionIds: string[]) =>
  allOf(tx, transactionIds, async (found) => {
    for (const chunk of inChunks(found, ID_WRITE)) await removeRows(tx, chunk);
  });
export const moveReceipts = (tx: Repository, from: string, to: string) =>
  allOf(tx, [from], async (found) => {
    for (const { row, receipt } of found) await write(tx, row, receiptValue({ ...receipt, transactionId: to }));
  });

/** The row's key and value, checked before anything is written: on the web a write can't be taken back. */
function rowOf({ id, transactionId, size, width, height }: NewReceipt): Pick<BudgetSetting, 'key' | 'value'> {
  const whole = (n: number) => Math.max(n > 0 ? 1 : 0, Math.round(n));
  const key = RECEIPT_PREFIX + id;
  const value = receiptValue({ transactionId, size, width: whole(width), height: whole(height), addedAt: new Date().toISOString() });
  if (!readReceipt({ key, value })) throw new Error(NOT_A_PHOTO);
  return { key, value };
}

/** Throws, in words for the owner, when this photo can't be added to the payment. */
async function check(tx: Repository, transactionId: string, photoId: string): Promise<Row | undefined> {
  const t = await must<Transaction>(tx, 'transactions', transactionId, 'Transaction');
  if (t.kind === 'transfer' || t.kind === 'revaluation') throw new Error('A transfer has no photos');
  const all = await liveRows(tx);
  const others = all.filter((r) => r.receipt.transactionId === transactionId && r.receipt.id !== photoId);
  if (others.length >= RECEIPT_LIMIT) throw new Error(RECEIPT_LIMIT_REACHED);
  return all.find((r) => r.receipt.id === photoId);
}

export function createReceiptServices(repo: Repository) {
  /** The row of a photo, also when it is deleted. */
  async function find(tx: Repository, photoId: string) {
    const { budgetId } = await systemCategory(tx, 'rta');
    const row = await tx.getIncludingDeleted<BudgetSetting>('budget_settings', budgetSettingId(budgetId, RECEIPT_PREFIX + photoId));
    const found = row && readReceipt(row);
    return found ? { row, ...found } : null;
  }

  return {
    /** Throws what addReceipt would throw now, for a caller that has something to do before. */
    async checkNewReceipt(photo: NewReceipt): Promise<void> {
      rowOf(photo);
      await check(repo, photo.transactionId, photo.id);
    },

    /** The payment must be saved already. The same photo twice is one. Throws RECEIPT_LIMIT_REACHED for a fourth. */
    async addReceipt(photo: NewReceipt): Promise<Receipt> {
      const { id, transactionId } = photo;
      const { key, value } = rowOf(photo);
      return repo.transaction(async (tx) => {
        const there = await check(tx, transactionId, id);
        if (there) return there.receipt;
        const { budgetId } = await must<Transaction>(tx, 'transactions', transactionId, 'Transaction');
        await write(tx, { id: budgetSettingId(budgetId, key), key }, value);
        return readReceipt({ key, value })!.receipt;
      });
    },

    /** Does nothing when it is removed already. */
    async removeReceipt(photoId: string): Promise<void> {
      await repo.transaction(async (tx) => {
        const row = (await liveRows(tx)).find((r) => r.receipt.id === photoId);
        if (row) await removeRows(tx, [row]);
      });
    },

    /** For a row that says that its photo was removed, but isn't deleted: on the web those are two writes. */
    async finishRemoval(rowId: string): Promise<void> {
      await repo.transaction(async (tx) => {
        const row = await tx.get<BudgetSetting>('budget_settings', rowId);
        if (row && readReceipt(row)?.removedAt) await tx.softDelete('budget_settings', rowId);
      });
    },

    /**
     * Runs `drop` for each of `photoIds` that is still removed, and returns those. Nothing can give one back in between: that is a
     * transaction as well.
     */
    dropRemoved(photoIds: string[], drop: (photoId: string) => void): Promise<string[]> {
      return repo.transaction(async (tx) => {
        const gone: string[] = [];
        for (const id of photoIds) {
          const found = await find(tx, id);
          if (!found?.row.deleted || found.removedAt === null) continue;
          drop(id);
          gone.push(id);
        }
        return gone;
      });
    },

    /** Gives back a photo that was removed, on a payment that is still there. */
    async undoRemoveReceipt(photoId: string): Promise<void> {
      await repo.transaction(async (tx) => {
        const found = await find(tx, photoId);
        if (!found) throw new Error('Photo not found');
        if (!found.row.deleted && found.removedAt === null) return;
        await check(tx, found.receipt.transactionId, photoId);
        await write(tx, found.row, receiptValue(found.receipt));
      });
    },
  };
}
export type ReceiptServices = ReturnType<typeof createReceiptServices>;
