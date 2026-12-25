import { isJpeg, RECEIPT_MAX_BYTES, type Receipt } from '../domain/receipts';

export const NOT_A_PHOTO = "This photo can't be used. Try another one.";
export const PHOTO_TOO_BIG = 'This photo is too big. Try another one.';

/**
 * Why a photo is not on the server: `waiting` goes up by itself; `refused` by the server, tried again once a day or by retry();
 * `phone-only`: there is no account.
 */
export type UploadState = 'waiting' | 'refused' | 'phone-only';
/** `missing`: neither here nor on the server, perhaps not uploaded yet by the phone that took it. `unreachable`: try again later. */
export type Picture = { state: 'ready'; uri: string } | { state: 'missing' } | { state: 'unreachable' };
/** A JPEG of at most RECEIPT_MAX_BYTES; a width or height with a fraction is rounded. The same `id` twice is one photo, for a try that is repeated. */
export type NewPhoto = { transactionId: string; bytes: Uint8Array; width: number; height: number; id?: string };

export type RunOptions = {
  /** The last sync got and sent everything. Only then are pictures deleted from the server. */
  isFresh?: boolean;
  /** Don't wait for the time of the next try, except for what was refused. */
  isUrgent?: boolean;
};

/** The photos of the budget: receiptQueue.ts on a phone, receiptsWeb.ts in a browser. */
export type ReceiptStore = {
  /**
   * For a payment that is saved already. On the phone the picture is then safe there and goes up by itself; on the web it is on the
   * server. When it throws, the photo wasn't added; the messages are for the owner.
   */
  add(photo: NewPhoto): Promise<Receipt>;
  /** The row at once; the pictures a day later. */
  remove(id: string): Promise<void>;
  undoRemove(id: string): Promise<void>;
  /** Where to show it from. Asks the server when it isn't here. Never throws. */
  picture(id: string): Promise<Picture>;
  /** The photos that are not on the server. */
  uploads(): Promise<Map<string, UploadState>>;
  /** The owner asks for one that waits or was refused. */
  retry(id: string): Promise<void>;
  /** One at a time. A call during a run joins it, or follows it when it asks for more. Never throws. */
  run(options?: RunOptions): Promise<void>;
  /** Resolves when nothing is going on any more, without waiting for the server. Until start(), nothing begins. */
  stop(): Promise<void>;
  start(): void;
  /** Fires when uploads() may give another answer. The rows have their own (Repository.onChange). */
  onChange(cb: () => void): () => void;
};

/** Throws, in words for the owner. */
export function checkPhoto(bytes: Uint8Array): void {
  if (!isJpeg(bytes)) throw new Error(NOT_A_PHOTO);
  if (bytes.length > RECEIPT_MAX_BYTES) throw new Error(PHOTO_TOO_BIG);
}
