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

/**
 * The pictures on the server. One request at a time, since the phone has room for five to a server and the payments need it as well.
 * Each has a time limit, which ends the request itself, as `stop` does. Everything throws only RemoteError.
 */
export type ReceiptRemote = {
  /** Also done when the server has it already: an earlier answer may have been lost. */
  upload(id: string, bytes: Uint8Array, stop?: AbortSignal): Promise<void>;
  /** Null when the server has no such picture (or not for this user, which it doesn't tell apart). */
  download(id: string, stop?: AbortSignal): Promise<Uint8Array | null>;
  /** Ones that aren't there do no harm. */
  remove(ids: string[], stop?: AbortSignal): Promise<void>;
};

const UPLOAD_MS = 120_000;
const DOWNLOAD_MS = 60_000;
const REMOVE_MS = 30_000;

/** `code` and `statusCode` are from the body: the HTTP `status` is 400 for nearly everything, and older servers send no `code`. */
type StorageFailure = { status?: number; statusCode?: string; code?: string; message: string };

/** Without a body of the Storage API the client repeats the HTTP status. Then a page answered instead, such as the sign-in of a Wi-Fi. */
const isFromStorage = ({ status, statusCode, code }: StorageFailure) => code !== undefined || (statusCode !== undefined && statusCode !== `${status}`);
const isThere = (e: StorageFailure) =>
  isFromStorage(e) && (e.code === undefined ? e.statusCode === '409' : e.code === 'KeyAlreadyExists' || e.code === 'ResourceAlreadyExists');
const isMissing = (e: StorageFailure) => isFromStorage(e) && e.statusCode === '404' && !/bucket/i.test(e.message);

function failureOf(e: StorageFailure): RemoteFailure {
  if (!isFromStorage(e)) return (e.status ?? 0) >= 500 ? 'later' : 'offline';
  if (e.statusCode === '413' || e.statusCode === '415') return 'refused';
  // A login that ran out has the same status, and is renewed by itself.
  return e.statusCode === '403' && !/jwt|token|\bexp\b|expired/i.test(e.message) ? 'refused' : 'later';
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

/** Runs `work` for `ms` at most, or until `stop`. Its signal then ends the request, and nobody waits for `work` to notice. */
async function limited<T>(ms: number, stop: AbortSignal | undefined, work: (signal: AbortSignal) => Promise<T>): Promise<T> {
  const abort = new AbortController();
  let end = () => {};
  const ended = new Promise<never>((_, reject) => {
    end = () => {
      reject(new RemoteError('offline'));
      abort.abort();
    };
  });
  const timer = setTimeout(end, ms);
  stop?.addEventListener('abort', end);
  try {
    if (stop?.aborted) throw new RemoteError('offline');
    return await Promise.race([work(abort.signal), ended]);
  } catch (e) {
    throw e instanceof RemoteError ? e : new RemoteError('offline');
  } finally {
    clearTimeout(timer);
    stop?.removeEventListener('abort', end);
  }
}

/** Only ever as `userId`: without a login the server answers a deletion as if there had been nothing to delete. */
export function supabaseReceipts(client: SupabaseClient, budgetId: string, userId: string): ReceiptRemote {
  let last: Promise<unknown> = Promise.resolve();
  function next<T>(ms: number, stop: AbortSignal | undefined, work: (signal: AbortSignal) => Promise<T>): Promise<T> {
    const run = last.then(() => limited(ms, stop, work));
    last = run.catch(() => {});
    return run;
  }

  const bucket = async (signal: AbortSignal) => {
    const { data } = await client.auth.getSession();
    if (data.session?.user.id !== userId) throw new RemoteError('later');
    if (signal.aborted) throw new RemoteError('offline');
    const api = client.storage.from(RECEIPT_BUCKET);
    // The client takes a signal only for a download. This one is made anew by each from(), so the signal is on this request alone.
    const own = api as unknown as { fetch: typeof fetch };
    const send = own.fetch;
    own.fetch = (input, init) => send(input, { ...init, signal });
    return api;
  };
  return {
    upload: (id, bytes, stop) =>
      next(UPLOAD_MS, stop, async (signal) => {
        // Not kept by a browser: after signing out nobody should find it there.
        const options = { contentType: 'image/jpeg', cacheControl: '0', upsert: false };
        const { error } = await (await bucket(signal)).upload(receiptPath(budgetId, id), bytes.slice().buffer, options);
        if (error && !isThere(error)) throw new RemoteError(failureOf(error));
      }),
    download: (id, stop) =>
      next(DOWNLOAD_MS, stop, async (signal) => {
        const { data, error } = await (await bucket(signal)).download(receiptPath(budgetId, id));
        if (error) {
          if (isMissing(error)) return null;
          throw new RemoteError(failureOf(error));
        }
        const bytes = await bytesOf(data);
        if (!isJpeg(bytes)) throw new RemoteError('later');
        return bytes;
      }),
    remove: (ids, stop) =>
      next(REMOVE_MS, stop, async (signal) => {
        const { error } = await (await bucket(signal)).remove(ids.map((id) => receiptPath(budgetId, id)));
        if (error) throw new RemoteError(failureOf(error));
      }),
  };
}
