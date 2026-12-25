import type { BudgetSetting } from './types';

/** A photo of a receipt is one budget_settings row: key RECEIPT_PREFIX + photo id, value receiptValue(). */
export const RECEIPT_PREFIX = 'receipt:';
export const RECEIPT_BUCKET = 'receipts';
export const RECEIPT_LIMIT = 3;
/** The bucket refuses anything larger (migration 0004). */
export const RECEIPT_MAX_BYTES = 2 * 1024 * 1024;
export const RECEIPT_LIMIT_REACHED = `A payment can have ${RECEIPT_LIMIT} photos. Remove one to add another.`;

export type Receipt = {
  /** Of the photo, not of its row: it names the file and the path on the server. */
  id: string;
  transactionId: string;
  /** Bytes. */
  size: number;
  width: number;
  height: number;
  addedAt: string;
};

const VERSION = 1;
const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;
export const isPhotoId = (v: string): boolean => v.length === 36 && UUID_RE.test(v);
const isCount = (v: unknown): v is number => typeof v === 'number' && Number.isSafeInteger(v) && v > 0;
const isTime = (v: unknown): v is string => typeof v === 'string' && !Number.isNaN(Date.parse(v));

/**
 * The stored JSON of a photo. `removedAt` is written just before the row is deleted when the owner removes the photo or its
 * payment. A restore deletes rows too, without it, and only a picture whose row has it is ever deleted from the server.
 */
export function receiptValue({ transactionId, size, width, height, addedAt }: Omit<Receipt, 'id'>, removedAt?: string): string {
  return JSON.stringify({ v: VERSION, transactionId, size, width, height, addedAt, removedAt });
}

type Stored = { receipt: Receipt; removedAt: string | null };

/** Null for anything that is not a photo of this version, in every field. Says nothing about whether the row is deleted. */
export function readReceipt(row: Pick<BudgetSetting, 'key' | 'value'>): Stored | null {
  if (!row.key.startsWith(RECEIPT_PREFIX)) return null;
  const id = row.key.slice(RECEIPT_PREFIX.length);
  if (!isPhotoId(id)) return null;
  let value: unknown;
  try {
    value = JSON.parse(row.value);
  } catch {
    return null;
  }
  if (typeof value !== 'object' || value === null) return null;
  const { v, transactionId, size, width, height, addedAt, removedAt } = value as Record<string, unknown>;
  if (v !== VERSION || typeof transactionId !== 'string' || !isCount(size) || !isCount(width) || !isCount(height)) return null;
  if (!isTime(addedAt) || (removedAt !== undefined && !isTime(removedAt))) return null;
  return { receipt: { id, transactionId, size, width, height, addedAt }, removedAt: removedAt ?? null };
}

const inOrder = (a: Receipt, b: Receipt) => Date.parse(a.addedAt) - Date.parse(b.addedAt) || (a.id < b.id ? -1 : 1);

/** The photos there are, the first added first. */
export function parseReceipts(settings: BudgetSetting[]): Receipt[] {
  return settings
    .flatMap((s) => {
      const found = s.deleted ? null : readReceipt(s);
      return found && found.removedAt === null ? [found.receipt] : [];
    })
    .sort(inOrder);
}

/** The photos that the owner removed. `settings` must hold the deleted rows. */
export function removedReceipts(settings: BudgetSetting[]): { id: string; removedAt: string }[] {
  return settings.flatMap((s) => {
    const found = s.deleted ? readReceipt(s) : null;
    return found && found.removedAt !== null ? [{ id: found.receipt.id, removedAt: found.removedAt }] : [];
  });
}

export const receiptPath = (budgetId: string, photoId: string): string => `${budgetId}/${photoId}.jpg`;

export const isJpeg = (bytes: Uint8Array): boolean => bytes[0] === 0xff && bytes[1] === 0xd8 && bytes[2] === 0xff;
