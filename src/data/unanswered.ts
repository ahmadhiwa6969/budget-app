import type { BudgetSetting } from '../domain/types';
import { UndoRefused } from './deletion';
import { type Change, type Repository, type TableName, Unanswered, UNDONE_FLAG } from './repository';
import { editable } from './serviceUtils';

// Web only: what follows when nobody answered the call that writes a whole transaction (see Repository.transaction). The phone's own
// database always answers, so nothing here ever happens there.

/** What became of it. Throws it again when still nobody answers. */
const answerOf = (e: Unanswered) =>
  e.settle().catch(() => {
    throw e;
  });

/** `work` as it can be called again after an error: what is done already isn't done twice. */
export function onceOnly<R>(work: () => Promise<R>): () => Promise<R> {
  let open: Unanswered | null = null;
  return async () => {
    if (open) {
      const { result } = open as Unanswered;
      const state = await answerOf(open);
      if (state === 'done') return result as R;
      if (state === 'unknown') throw new UndoRefused('This was changed on another device at the same moment. Please look at it.');
      open = null;
    }
    try {
      return await work();
    } catch (e) {
      if (e instanceof Unanswered) open = e;
      throw e;
    }
  };
}

/** Every column that can hold the id of a row that a save adds beside the entry itself. */
const REFERENCES: Partial<Record<TableName, [TableName, string][]>> = {
  payees: [['transactions', 'payeeId'], ['scheduled_transactions', 'payeeId']],
  category_groups: [['categories', 'groupId']],
  categories: [
    ['transactions', 'categoryId'],
    ['subtransactions', 'categoryId'],
    ['scheduled_transactions', 'categoryId'],
    ['assignments', 'categoryId'],
    ['payees', 'defaultCategoryId'],
  ],
  accounts: [
    ['transactions', 'accountId'],
    ['transactions', 'transferAccountId'],
    ['scheduled_transactions', 'accountId'],
    ['scheduled_transactions', 'transferAccountId'],
    ['transfer_shortcuts', 'fromAccountId'],
    ['transfer_shortcuts', 'toAccountId'],
  ],
};

/** Whether something else needs this row by now. Settings (favourites, among others) hold ids in their text. */
async function isUsed(tx: Repository, table: TableName, id: string): Promise<boolean> {
  for (const [from, column] of REFERENCES[table]!) if ((await tx.list<Record<string, unknown>>(from, { [column]: id })).length) return true;
  return (await tx.list<BudgetSetting>('budget_settings')).some((s) => s.key.includes(id) || s.value.includes(id));
}

const MEANWHILE = 'This was saved already, and changed on another device since. Please close this and look at it.';

/**
 * Gives the rows of a transaction back what they had: all of them, or none, when another device changed one since. A payee, a category or
 * an account that others changed or use stays.
 */
async function takeBack(tx: Repository, changes: Change[]): Promise<void> {
  // First what names other rows, so that isUsed doesn't find it.
  const isShared = ({ table }: Change) => table in REFERENCES;
  for (const change of [...changes.filter((c) => !isShared(c)), ...changes.filter(isShared)]) {
    const { table, was, now } = change;
    const stored = await tx.getIncludingDeleted<Change['now']>(table, now.id);
    if (stored?.updatedAt !== now.updatedAt) {
      if (isShared(change)) continue;
      throw new Error(MEANWHILE);
    }
    if (was && !was.deleted) await tx.upsert(table, editable(was as never));
    else if (isShared(change) && (await isUsed(tx, table, now.id))) continue;
    else {
      // So that a schedule can enter it again.
      if (table === 'transactions') await tx.updateMany<{ flag: string }>(table, [now.id], { flag: UNDONE_FLAG });
      await tx.softDelete(table, now.id);
    }
  }
}

/**
 * The tries to save one entry. After one that nobody answered, the next takes back what that one did, if it did anything, and saves the
 * entry as it is now. One try at a time.
 */
export function createTries(repo: Repository) {
  let undo: (() => Promise<void>) | null = null;
  let isRunning = false;
  return async <R>(write: () => Promise<R>): Promise<R> => {
    if (isRunning) throw new Error('This entry is still being saved.');
    isRunning = true;
    try {
      await undo?.();
      undo = null;
      return await write();
    } catch (e) {
      if (!(e instanceof Unanswered)) throw e;
      undo ??= undoing(repo, e);
      throw new Error("The server didn't answer, so this may be saved already. You can safely try again: it isn't saved twice.");
    } finally {
      isRunning = false;
    }
  };
}
export type Tries = ReturnType<typeof createTries>;

/** Finds out what became of a transaction that nobody answered, and takes it back. */
function undoing(repo: Repository, unanswered: Unanswered): () => Promise<void> {
  const back = onceOnly(() => repo.transaction((tx) => takeBack(tx, unanswered.changes)));
  let isDone = false;
  return async () => {
    // Not asked again once it is known: by then it can be taken back.
    const state = isDone ? 'done' : await answerOf(unanswered);
    if (state === 'unknown') throw new Error(MEANWHILE);
    isDone = state === 'done';
    if (isDone) await back();
  };
}
