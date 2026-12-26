import { CAPTURE_FAILED, captureStore, type CaptureTx } from '../../data/captureStore';
import { UndoRefused } from '../../data/deletion';
import type { Repository } from '../../data/repository';
import type { Services, TransactionWriters } from '../../data/services';
import type { Db } from '../../data/sqliteRepository';
import { captureGeneration, isClearingCapture } from './clear';

export type CaptureTarget = { repo: Repository; services: Services; db: Db; budgetId: string };

/** Capture was turned off, the user signed out, or another budget took over, while this was going on. */
export class CaptureStopped extends Error {
  constructor() {
    super('Payment capture was turned off.');
  }
}

/** Everything one step may read and write: the ledger, and the captured messages beside it. */
export type CaptureStep = { repo: Repository; write: TransactionWriters; store: CaptureTx };

/**
 * The message of an error that may be shown and stored: our services throw plain errors with text for the user. Any
 * other error (drizzle's, the database driver's) can carry the values of a row, so it becomes a fixed phrase.
 */
export function safeMessage(e: unknown): string {
  const isOurs = e instanceof Error && Object.getPrototypeOf(e) === Error.prototype && e.cause === undefined && !('code' in e);
  return isOurs ? e.message : CAPTURE_FAILED;
}

/**
 * Runs `fn` as one transaction over the ledger and the captured messages, so a payment is never written without its
 * message being marked. When capture is cleared or stopped after `generation`, or `isWanted` turns false, even during
 * `fn`, nothing is written.
 */
export async function captureTransaction<R>(
  t: CaptureTarget,
  generation: number,
  fn: (step: CaptureStep) => Promise<R>,
  isWanted: () => boolean = () => true,
): Promise<R> {
  const store = captureStore(t.db);
  const assertCurrent = () => {
    if (isClearingCapture() || captureGeneration() !== generation || !isWanted()) throw new CaptureStopped();
  };
  try {
    assertCurrent();
    const result = await t.services.inTransaction(async (repo, write) => {
      assertCurrent(); // it may have waited for the database
      const done = await fn({ repo, write, store: store.inTransaction });
      assertCurrent();
      return done;
    });
    store.announce();
    return result;
  } catch (e) {
    throw e instanceof CaptureStopped || e instanceof UndoRefused ? e : new Error(safeMessage(e));
  }
}
