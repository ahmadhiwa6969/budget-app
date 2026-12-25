import type { BackupRows } from '../domain/backup';
import { rateGetter } from '../domain/rates';
import { occurrenceAt, occurrenceId } from '../domain/schedule';
import type { Assignment } from '../domain/types';
import { uuidv7 } from 'uuidv7';
import { captureStore } from './captureStore';
import { draftStore } from './draftStore';
import { createMemoryRepository } from './memoryRepository';
import { ALL_TABLES, type TableName, type UpsertInput } from './repository';
import { createServices } from './services';
import { type BudgetRows, createSqliteRepository, type Db, replaceBudgetRows } from './sqliteRepository';

type Row = Record<string, unknown>;

export const CHANGED_MEANWHILE = 'Your budget changed meanwhile. Look at it again.';

/** The budget is not the one that was read before. Nothing was changed. */
export class BudgetChanged extends Error {
  constructor() {
    super(CHANGED_MEANWHILE);
    this.name = 'BudgetChanged';
  }
}

/** All live rows of the budget at one moment. A second row in `budgets`, which nothing uses, is left out. */
export async function readBudget(db: Db, budgetId: string): Promise<BackupRows> {
  return createSqliteRepository(db, budgetId).transaction(async (tx) => {
    const rows: Partial<Record<TableName, Row[]>> = {};
    for (const t of ALL_TABLES) {
      const live = await tx.list<Row>(t);
      rows[t] = t === 'budgets' ? live.filter((b) => b.id === budgetId) : live;
    }
    return rows as BackupRows;
  });
}

/** Values as JSON knows them; the order of names in an object does not count. */
function sameValue(a: unknown, b: unknown): boolean {
  if (a === b) return true;
  if (typeof a !== 'object' || typeof b !== 'object' || a === null || b === null) return false;
  const [x, y] = [a as Row, b as Row];
  const keys = Object.keys(x);
  return Array.isArray(a) === Array.isArray(b) && keys.length === Object.keys(y).length && keys.every((k) => k in y && sameValue(x[k], y[k]));
}

function sameRows(a: Row[], b: Row[]): boolean {
  if (a.length !== b.length) return false;
  const byId = new Map(a.map((r) => [r.id, r]));
  return byId.size === a.length && b.every((r) => sameValue(byId.get(r.id), r));
}

/** Whether both hold the same rows with the same values, their times of change too. The order does not count. */
export const sameBudget = (a: BackupRows, b: BackupRows): boolean => ALL_TABLES.every((t) => sameRows(a[t], b[t]));

/**
 * What the app does with a budget when it starts, done to the rows of a backup before they are written: the missing system
 * categories, and the payments that are due by `today`, to be approved. `entered` is their number. In the transaction of the
 * restore they can't get lost when the app closes right after it.
 */
export async function settleBackup(rows: BackupRows, today: string): Promise<{ rows: BackupRows; entered: number }> {
  const repo = createMemoryRepository(rows.budgets[0].id);
  await repo.transaction(async (tx) => {
    // The assignments play no part, and that repository looks through all of them for each one.
    for (const t of ALL_TABLES) if (t !== 'assignments') await tx.upsertMany(t, rows[t] as UpsertInput<unknown>[]);
  });
  const read = async (t: TableName) => new Map((await repo.list<Row>(t)).map((r) => [r.id, r]));
  const before = new Map<TableName, Map<unknown, Row>>();
  for (const t of ALL_TABLES) before.set(t, await read(t));

  const services = createServices(repo, rateGetter({ current: rows.rates }));
  await services.repairSystemCategories();
  // One that fails stays due, and the app says so when it tries again. Its error can name an account of the file, so no log here.
  const entered = await services.autoEnterDue(today, () => {});

  const settled: Partial<Record<TableName, Row[]>> = {};
  for (const t of ALL_TABLES) {
    const now = await read(t);
    const changed = (id: unknown) => now.get(id)?.updatedAt !== before.get(t)!.get(id)?.updatedAt;
    const old = (rows[t] as Row[]).map((r) => (changed(r.id) ? now.get(r.id)! : r));
    settled[t] = [...old, ...[...now.values()].filter((r) => !before.get(t)!.has(r.id))];
  }
  return { rows: settled as BackupRows, entered };
}

/**
 * One live assignment per category and month, here and on the server. The row that is there now keeps its id, so a push never
 * has to delete one and add another for the same place.
 */
function placeAssignments(next: Assignment[], live: Assignment[]): Assignment[] {
  const place = (a: Assignment) => `${a.categoryId}|${a.month}`;
  const idAt = new Map(live.map((a) => [place(a), a.id]));
  const taken = new Set(live.map((a) => a.id));
  return next.map((a) => ({ ...a, id: idAt.get(place(a)) ?? (taken.has(a.id) ? uuidv7() : a.id) }));
}

/** Enough to find what was entered early or deleted after the backup, without an end for a schedule that has none. */
const MAX_AHEAD = 400;

/**
 * Payments of schedules that are deleted already, and whose turn in the schedule of the file is still to come. Had they been
 * deleted before the backup, that schedule would have counted them; so this happened after it, and is undone too.
 */
function undoneOccurrences(stored: Row[], next: BackupRows): string[] {
  const deleted = new Map<unknown, Set<string>>();
  for (const t of stored) {
    if (!t.deleted || t.scheduleId === null) continue;
    const ids = deleted.get(t.scheduleId);
    if (ids) ids.add(t.id as string);
    else deleted.set(t.scheduleId, new Set([t.id as string]));
  }
  const undone: string[] = [];
  for (const s of next.scheduled_transactions) {
    const left = deleted.get(s.id);
    if (!left) continue;
    for (let i = s.enteredCount; left.size > 0 && i < s.enteredCount + MAX_AHEAD; i++) {
      const date = occurrenceAt(s, i);
      if (date === null) break;
      for (const id of [occurrenceId(s.id, date), occurrenceId(s.id, date, 'to')]) if (left.delete(id)) undone.push(id);
    }
  }
  return undone;
}

const withoutTime = ({ updatedAt: _, ...row }: Row): Row => row;

/**
 * Replaces the budget by `next` in one transaction, if it is still exactly `seen` (from `readBudget`), else throws
 * BudgetChanged. Every write counts as a change, whoever made it: each gives its row a new time. Links of captured payments to
 * transactions that go away are cleared with it, and the unfinished payment goes. Any failure leaves the budget as it was.
 */
export async function replaceBudget(db: Db, budgetId: string, seen: BackupRows, next: BackupRows): Promise<void> {
  const capture = captureStore(db);
  const tx = createSqliteRepository(db, budgetId);
  let rows: BudgetRows;
  let settleDraft: ((isCommitted: boolean) => Promise<void>) | undefined;
  const run = replaceBudgetRows(
    db,
    budgetId,
    (stored) => {
      const live = Object.fromEntries(ALL_TABLES.map((t) => [t, stored[t].filter((r) => !r.deleted)])) as unknown as BackupRows;
      if (!sameBudget(seen, live)) throw new BudgetChanged();
      rows = { ...next, assignments: placeAssignments(next.assignments, live.assignments) };
      return { rows, undone: undoneOccurrences(stored.transactions, next) };
    },
    async () => {
      // `list` takes no lock, so it reads inside the open transaction.
      for (const t of ALL_TABLES) {
        const written = (await tx.list<Row>(t)).filter((r) => t !== 'budgets' || r.id === budgetId);
        if (!sameRows(rows[t].map(withoutTime), written.map(withoutTime))) throw new Error('The rows were not written as they are in the backup.');
      }
      await capture.inTransaction.settleLost();
      settleDraft = await draftStore(db).dropInTransaction();
    },
  );
  try {
    await run;
  } catch (e) {
    await settleDraft?.(false);
    throw e;
  }
  await settleDraft?.(true);
  capture.announce();
}
