import { budgetSettingId } from '../domain/budgetSettings';
import { parseReceipts, readReceipt, type Receipt, RECEIPT_LIMIT, RECEIPT_LIMIT_REACHED, RECEIPT_PREFIX, receiptValue } from '../domain/receipts';
import type { BudgetSetting, Transaction } from '../domain/types';
import type { Repository } from './repository';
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

async function removeRow(tx: Repository, { row, receipt }: Row): Promise<void> {
  // Two writes: on the web a cut between them leaves a photo that nobody sees, and whose picture stays.
  await write(tx, row, receiptValue(receipt, new Date().toISOString()));
  await tx.softDelete('budget_settings', row.id);
}

/**
 * The photos of payments that are about to be deleted. Read them before: on the web a transaction isn't one change, and what fails
 * then has changed nothing. Remove or move them after: a photo without its payment is a lesser loss than the other way round.
 */
export async function takeReceipts(tx: Repository, transactionIds: string[]) {
  const mine = (await liveRows(tx)).filter((r) => transactionIds.includes(r.receipt.transactionId));
  return {
    async remove(): Promise<void> {
      for (const r of mine) await removeRow(tx, r);
    },
    /** To the row that takes the payment's place. */
    async moveTo(transactionId: string): Promise<void> {
      for (const { row, receipt } of mine) await write(tx, row, receiptValue({ ...receipt, transactionId }));
    },
  };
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
    async checkNewReceipt(transactionId: string, photoId: string): Promise<void> {
      await check(repo, transactionId, photoId);
    },

    /** The payment must be saved already. The same photo twice is one. Throws RECEIPT_LIMIT_REACHED for a fourth. */
    addReceipt({ id, transactionId, size, width, height }: NewReceipt): Promise<Receipt> {
      return repo.transaction(async (tx) => {
        const there = await check(tx, transactionId, id);
        if (there) return there.receipt;
        const { budgetId } = await must<Transaction>(tx, 'transactions', transactionId, 'Transaction');
        const key = RECEIPT_PREFIX + id;
        const value = receiptValue({ transactionId, size, width, height, addedAt: new Date().toISOString() });
        const [saved] = parseReceipts([await write(tx, { id: budgetSettingId(budgetId, key), key }, value)]);
        if (!saved) throw new Error('This is not a photo');
        return saved;
      });
    },

    /** Does nothing when it is removed already. */
    async removeReceipt(photoId: string): Promise<void> {
      await repo.transaction(async (tx) => {
        const row = (await liveRows(tx)).find((r) => r.receipt.id === photoId);
        if (row) await removeRow(tx, row);
      });
    },

    /** For a row that says that its photo was removed, but isn't deleted: on the web those are two writes. */
    async finishRemoval(rowId: string): Promise<void> {
      await repo.transaction(async (tx) => {
        const row = await tx.get<BudgetSetting>('budget_settings', rowId);
        if (row && readReceipt(row)?.removedAt) await tx.softDelete('budget_settings', rowId);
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
