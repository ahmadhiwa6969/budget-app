import { inChunks } from '../domain/many';
import type { Assignment, Category, CategoryGroup, Payee, ScheduledTransaction, Subtransaction, Transaction } from '../domain/types';
import { type Assigned, changeAssigned, checkAssigned, joined, Meanwhile, PartlyUndone, putBackAssigned, settled } from './assigned';
import { UndoRefused } from './deletion';
import { ID_WRITE, Overtaken, type Repository, type TableName } from './repository';
import { editable, isInflowCategory, isWritten, must, NO_ANSWER, outcomeOf } from './serviceUtils';

// Deleting a category (or merging it into another one, which writes the same), and bringing back exactly what that changed.

/** The rows that name a category, and in which column. */
const USERS = [
  ['transactions', 'categoryId'],
  ['subtransactions', 'categoryId'],
  ['payees', 'defaultCategoryId'],
  ['scheduled_transactions', 'categoryId'],
] as const;
type User = Transaction & Subtransaction & Payee & ScheduledTransaction;

/** What the deletion of a category changed. Its rows all had `category`, and got the one with the id `to`. */
export type CategoryDeletion = {
  category: Category;
  group: CategoryGroup | null;
  to: string;
  rows: Record<(typeof USERS)[number][0], string[]>;
  /** The payment of each of the split parts in `rows`. */
  paymentOf: Record<string, string>;
  assigned: Assigned | null;
  /** Set by an undo that has begun to bring the category back. */
  isBegun?: true;
  /** Web only, set by an undo that failed at its rows: the category and its money are back, and belong to the owner again. */
  isMoneyBack?: true;
};
/**
 * On the phone it is all or nothing, and a failure throws. On the web what was done before a request failed stays: `failed` is `partly`
 * when the category is still there, and `unsure` when nobody knows that; `why` is what went wrong. It can then be called with this as
 * `earlier` and the same replacement, and does the rest: its answer stands for both.
 */
export type CategoryDeleted = { undo: CategoryDeletion; failed: null | 'partly' | 'unsure'; why?: string };
/** How many payments stay in the other category's place, for they were changed since. */
export type CategoryBack = { changed: number };

/** How often the money of a category is moved when another device gives it more meanwhile. */
const TRIES = 3;

/** Moves transactions, subtransactions, assignments (summed per month), payee defaults and schedules, then deletes. */
export async function removeCategory(tx: Repository, sourceId: string, replacementId: string, earlier?: CategoryDeleted | null): Promise<CategoryDeleted> {
  if (!replacementId || replacementId === sourceId) throw new Error('A different replacement category is required');
  if (earlier && earlier.undo.to !== replacementId) throw new Error('A part of this is done already. Undo that first to choose another category.');
  const source = await tx.get<Category>('categories', sourceId);
  if (earlier && !source) return { undo: earlier.undo, failed: null }; // its last request did arrive
  if (!source) throw new Error('Category not found');
  const replacement = await must<Category>(tx, 'categories', replacementId, 'Replacement category');
  if (source.systemKey) throw new Error('Cannot delete a system category');
  if (isInflowCategory(replacement)) throw new Error('Ready to Assign / Rate change cannot be a replacement category');
  const undo: CategoryDeletion = earlier?.undo ?? {
    category: source,
    group: await tx.get<CategoryGroup>('category_groups', source.groupId),
    to: replacementId,
    rows: { transactions: [], subtransactions: [], payees: [], scheduled_transactions: [] },
    paymentOf: {},
    assigned: null,
  };

  let isBegun = !!earlier;
  /** False when nobody knows whether it is done. */
  const write = async (table: TableName, run: () => Promise<unknown>): Promise<boolean> => {
    const out = await outcomeOf(tx, table, run);
    isBegun = true;
    if (typeof out === 'object' && 'landed' in out) throw new Overtaken(out.landed);
    return out === 'all';
  };
  try {
    // Schedules too: a schedule left on a deleted category could never be entered again.
    for (const [table, column] of USERS) {
      if (table === 'payees') await moveAssigned();
      const found = await tx.list<User>(table, { [column]: sourceId });
      for (const chunk of inChunks(found, ID_WRITE)) {
        const ids = chunk.map((r) => r.id);
        undo.rows[table] = [...new Set([...undo.rows[table], ...ids])];
        if (table === 'subtransactions') for (const r of chunk) undo.paymentOf[r.id] = r.transactionId;
        if (!(await write(table, () => tx.updateMany<User>(table, ids, { [column]: replacementId })))) throw new Error(NO_ANSWER);
      }
    }
    // Its rows of 0 count for nothing. On the web they stay: another device can have given one of them money a moment ago, and in a category
    // that is gone that is ready to assign again, but in a deleted row it would be hidden from an undo.
    if (tx.isPiecemeal) await moveAssigned();
    else await tx.softDeleteMany('assignments', (await tx.list<Assignment>('assignments', { categoryId: sourceId })).map((a) => a.id));
    const isKnown = await write('categories', () => tx.softDelete('categories', sourceId));
    return isKnown ? { undo, failed: null } : { undo, failed: 'unsure' };
  } catch (e) {
    if (!tx.isPiecemeal || !isBegun) throw e;
    return { undo, failed: 'partly', why: e instanceof Error ? e.message : String(e) };
  }

  /** One write takes the money from the one and gives it to the other, for all months. Again, when the one has got more meanwhile. */
  async function moveAssigned(): Promise<void> {
    if (undo.assigned) undo.assigned = await settled(tx, undo.assigned);
    for (let i = 0; i <= TRIES; i++) {
      const months = (await tx.list<Assignment>('assignments', { categoryId: sourceId })).filter((a) => a.amountIqd !== 0).map((a) => a.month);
      if (!months.length) return;
      const [from, to] = [sourceId, replacementId].map((categoryId) => (month: string) => ({ categoryId, month }));
      const done = await changeAssigned(
        tx,
        months.flatMap((month) => [from(month), to(month)]),
        (was) => months.flatMap((month) => [0, was(to(month)) + was(from(month))]),
      );
      if (!done) continue;
      undo.assigned = joined(undo.assigned, done);
      isBegun = true;
      if (done.failed) throw new Error(done.failed === 'unsure' ? NO_ANSWER : new Meanwhile().message);
    }
    throw new Meanwhile();
  }
}

/**
 * Brings the category back, its money and all that was in it. Throws UndoRefused, and changes nothing, when one of the amounts was changed
 * since or its place is gone. Rows that got another category since keep that one. Another error means that it can be called again.
 */
export async function bringCategoryBack(tx: Repository, d: CategoryDeletion): Promise<CategoryBack> {
  const { category, to, rows, paymentOf } = d;
  const isBack = (await tx.get<Category>('categories', category.id)) !== null;
  if (d.isMoneyBack && !isBack) throw new UndoRefused(`Category ${category.name} was deleted again.`);
  if (!d.isMoneyBack) {
    try {
      if (d.assigned && !d.assigned.undoing) {
        d.assigned = await settled(tx, d.assigned);
        if (d.assigned) await checkAssigned(tx, d.assigned, [category.id]);
      }
      if (!isBack) {
        await checkPlace(tx, category, d.group);
        d.isBegun = true;
        // First, so that no row ever has a category that isn't there.
        if (!(await isWritten(tx, 'categories', () => tx.upsertMany<Category>('categories', [editable(category)])))) throw new Error(NO_ANSWER);
      }
      if (d.assigned) await putBackAssigned(tx, d.assigned);
    } catch (e) {
      if (!tx.isPiecemeal || !d.isBegun || !(e instanceof UndoRefused) || e instanceof PartlyUndone) throw e;
      // Nothing is undone, so the category that came back a moment ago goes again. One that is there since an earlier try can be in use.
      if (!isBack && (await isWritten(tx, 'categories', () => tx.softDelete('categories', category.id)).catch(() => false))) throw e;
      throw new UndoRefused(`${e.message} Only the category ${category.name} itself is back.`);
    }
    if (tx.isPiecemeal) d.isMoneyBack = true;
  }
  const changed = new Set<string>();
  for (const [table, column] of USERS)
    for (const chunk of inChunks(rows[table], ID_WRITE)) {
      const now = await tx.listIn<User>(table, 'id', chunk);
      const mine = now.filter((r) => r[column] === to).map((r) => r.id);
      await tx.updateMany<User>(table, mine, { [column]: category.id });
      const others = now.filter((r) => r[column] !== to && r[column] !== category.id);
      if (table === 'transactions') others.forEach((r) => changed.add(r.id));
      if (table === 'subtransactions') {
        others.forEach((r) => changed.add(r.transactionId));
        const live = new Set(now.map((r) => r.id));
        const replaced = chunk.filter((id) => !live.has(id)).map((id) => paymentOf[id]);
        (await tx.listIn<Transaction>('transactions', 'id', replaced)).forEach((t) => changed.add(t.id));
      }
    }
  return { changed: changed.size };
}

async function checkPlace(tx: Repository, category: Category, group: CategoryGroup | null): Promise<void> {
  const now = await tx.get<CategoryGroup>('category_groups', category.groupId);
  if (!now && group) throw new UndoRefused(`Its group ${group.name} was deleted meanwhile, so this isn't undone.`);
  const twin = (await tx.list<Category>('categories', { groupId: category.groupId })).find((c) => c.name.toLowerCase() === category.name.toLowerCase());
  if (twin) throw new UndoRefused(`${now?.name ?? 'Its group'} has a new category named ${twin.name}, so this isn't undone.`);
}
