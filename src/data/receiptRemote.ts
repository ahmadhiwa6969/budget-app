import type { SupabaseClient } from '@supabase/supabase-js';
import { isJpeg, RECEIPT_BUCKET, receiptPath } from '../domain/receipts';

/**
 * Why a request failed. `offline`: the server wasn't reached, so nothing else will be either. `later`: it couldn't do it now.
 * `refused`: too large, of another type or not allowed, which trying again soon won't change.
 */
export type RemoteFailure = 'offline' | 'later' | 'refused';

/** Carries nothing of the server's answer, which can name a path. */
export class RemoteError extends Error {
  constructor(readonly kind: RemoteFailure) {
    super(`The pictures on the server: ${kind}`);
    this.name = 'RemoteError';
  }
}

/** The pictures on the server. Everything has a time limit and throws only RemoteError. */
export type ReceiptRemote = {
  /** Also done when the server has it already: an earlier answer may have been lost. */
  upload(id: string, bytes: Uint8Array): Promise<void>;
  /** Null when the server has no such picture (or not for this user, which it doesn't tell apart). */
  download(id: string): Promise<Uint8Array | null>;
  /** Ones that aren't there do no harm. */
  remove(ids: string[]): Promise<void>;
};

const UPLOAD_MS = 120_000;
const DOWNLOAD_MS = 60_000;
const REMOVE_MS = 30_000;

/** `status` and `code` as in the body of the answer: the HTTP status is 400 for nearly everything, and older servers send no `code`. */
type StorageFailure = { statusCode?: string; code?: string; message: string };

const isThere = ({ code, statusCode }: StorageFailure) =>
  code === undefined ? statusCode === '409' : code === 'KeyAlreadyExists' || code === 'ResourceAlreadyExists';
const isMissing = ({ statusCode, message }: StorageFailure) => statusCode === '404' && !/bucket/i.test(message);

function failureOf({ statusCode, message }: StorageFailure): RemoteFailure {
  if (!statusCode) return 'offline';
  if (statusCode === '413' || statusCode === '415') return 'refused';
  // A login that ran out has the same status, and is renewed by itself.
  return statusCode === '403' && !/jwt|token|\bexp\b|expired/i.test(message) ? 'refused' : 'later';
}

/** React Native's blobs have no arrayBuffer(). */
export async function bytesOf(blob: Blob): Promise<Uint8Array> {
  if (typeof blob.arrayBuffer === 'function') return new Uint8Array(await blob.arrayBuffer());
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(new Uint8Array(reader.result as ArrayBuffer));
    reader.onerror = () => reject(new Error('The picture could not be read.'));
    reader.readAsArrayBuffer(blob);
  });
}

async function limited<T>(ms: number, work: (signal: AbortSignal) => Promise<T>): Promise<T> {
  const abort = new AbortController();
  let timer: ReturnType<typeof setTimeout> | undefined;
  const late = new Promise<never>((_, reject) => {
    timer = setTimeout(() => {
      reject(new RemoteError('offline'));
      abort.abort();
    }, ms);
  });
  try {
    return await Promise.race([work(abort.signal), late]);
  } catch (e) {
    throw e instanceof RemoteError ? e : new RemoteError('offline');
  } finally {
    clearTimeout(timer);
  }
}

/** Only ever as `userId`: without a login the server answers a deletion as if there had been nothing to delete. */
export function supabaseReceipts(client: SupabaseClient, budgetId: string, userId: string): ReceiptRemote {
  const bucket = async () => {
    const { data } = await client.auth.getSession();
    if (data.session?.user.id !== userId) throw new RemoteError('later');
    return client.storage.from(RECEIPT_BUCKET);
  };
  return {
    upload: (id, bytes) =>
      limited(UPLOAD_MS, async () => {
        // Not kept by a browser: after signing out nobody should find it there.
        const options = { contentType: 'image/jpeg', cacheControl: '0', upsert: false };
        const { error } = await (await bucket()).upload(receiptPath(budgetId, id), bytes.slice().buffer, options);
        if (error && !isThere(error)) throw new RemoteError(failureOf(error));
      }),
    download: (id) =>
      limited(DOWNLOAD_MS, async (signal) => {
        const { data, error } = await (await bucket()).download(receiptPath(budgetId, id), {}, { signal });
        if (error) {
          if (isMissing(error)) return null;
          throw new RemoteError(failureOf(error));
        }
        const bytes = await bytesOf(data);
        if (!isJpeg(bytes)) throw new RemoteError('later');
        return bytes;
      }),
    remove: (ids) =>
      limited(REMOVE_MS, async () => {
        const { error } = await (await bucket()).remove(ids.map((id) => receiptPath(budgetId, id)));
        if (error) throw new RemoteError(failureOf(error));
      }),
  };
}
