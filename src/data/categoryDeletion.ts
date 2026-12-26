import { inChunks } from '../domain/many';
import type { Assignment, Category, CategoryGroup, Payee, ScheduledTransaction, Subtransaction, Transaction } from '../domain/types';
import { type AssignedDone, changeAssigned, checkAssigned, putBackAssigned } from './assigned';
import { UndoRefused } from './deletion';
import { ID_WRITE, type Repository } from './repository';
import { editable, isInflowCategory, isWritten, must, NO_ANSWER } from './serviceUtils';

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
  assigned: AssignedDone | null;
  /** Web only, set by an undo that failed at its rows: the category and its money are back, and belong to the owner again. */
  isMoneyBack?: true;
};
/**
 * On the phone it is all or nothing, and a failure throws. On the web what was done before a request failed stays: `failed` is `partly`
 * when the category is still there, and `unsure` when nobody knows that. It can then be called with this as `earlier`, and does the rest.
 */
export type CategoryDeleted = { undo: CategoryDeletion; failed: null | 'partly' | 'unsure' };
/** How many payments stay in the other category's place, for they were changed since. */
export type CategoryBack = { changed: number };

class Unknown extends Error {}

/** Moves transactions, subtransactions, assignments (summed per month), payee defaults and schedules, then deletes. */
export async function removeCategory(tx: Repository, sourceId: string, replacementId: string, earlier?: CategoryDeleted | null): Promise<CategoryDeleted> {
  if (!replacementId || replacementId === sourceId) throw new Error('A different replacement category is required');
  if (earlier && earlier.undo.to !== replacementId) {
    await bringCategoryBack(tx, earlier.undo);
    earlier = null;
  }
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
    assigned: null,
  };

  let isBegun = !!earlier;
  let isLast = false;
  const write = async (run: () => Promise<unknown>, isThere: () => Promise<boolean>) => {
    const isKnown = await isWritten(tx, run, isThere);
    isBegun = true;
    if (!isKnown) throw new Unknown(NO_ANSWER);
  };
  try {
    // Schedules too: a schedule left on a deleted category could never be entered again.
    for (const [table, column] of USERS) {
      if (table === 'payees') await moveAssigned();
      const ids = (await tx.list<User>(table, { [column]: sourceId })).map((r) => r.id);
      for (const chunk of inChunks(ids, ID_WRITE)) {
        undo.rows[table] = [...new Set([...undo.rows[table], ...chunk])];
        await write(
          () => tx.updateMany<User>(table, chunk, { [column]: replacementId }),
          async () => (await tx.listIn<User>(table, 'id', chunk)).some((r) => r[column] === replacementId),
        );
      }
    }
    const empty = (await tx.list<Assignment>('assignments', { categoryId: sourceId })).map((a) => a.id);
    for (const chunk of inChunks(empty, ID_WRITE))
      await write(() => tx.softDeleteMany('assignments', chunk), async () => (await tx.listIn<Assignment>('assignments', 'id', chunk)).length < chunk.length);
    isLast = true;
    await write(() => tx.softDelete('categories', sourceId), async () => (await tx.get('categories', sourceId)) === null);
    return { undo, failed: null };
  } catch (e) {
    if (!tx.isPiecemeal || !isBegun) throw e;
    return { undo, failed: isLast && e instanceof Unknown ? 'unsure' : 'partly' };
  }

  /** One write takes the money from the one and gives it to the other, for all months. */
  async function moveAssigned(): Promise<void> {
    const had = await tx.list<Assignment>('assignments', { categoryId: sourceId });
    const months = [...new Set([...had, ...(undo.assigned?.undo.places ?? [])].map((a) => a.month))];
    const places = months.flatMap((month) => [sourceId, replacementId].map((categoryId) => ({ categoryId, month })));
    if (!places.length) return;
    const done = await changeAssigned(
      tx,
      places,
      (was) => months.flatMap((month) => [0, was({ categoryId: replacementId, month }) + was({ categoryId: sourceId, month })]),
      undo.assigned,
    );
    if (!done) return;
    undo.assigned = done;
    isBegun = true;
    if (done.isUnsure) throw new Unknown(NO_ANSWER);
  }
}

/**
 * Brings the category back, its money and all that was in it. Throws UndoRefused, and changes nothing, when one of the amounts was changed
 * since or its place is gone. Rows that got another category since keep that one. Another error means that it can be called again.
 */
export async function bringCategoryBack(tx: Repository, d: CategoryDeletion): Promise<CategoryBack> {
  const { category, to, rows, assigned } = d;
  const isBack = (await tx.get<Category>('categories', category.id)) !== null;
  if (d.isMoneyBack && !isBack) throw new UndoRefused(`Category ${category.name} was deleted again.`);
  if (!d.isMoneyBack) {
    if (assigned) await checkAssigned(tx, assigned.undo, [category.id]);
    if (!isBack) {
      await checkPlace(tx, category, d.group);
      // First, so that no row ever has a category that isn't there.
      const isKnown = await isWritten(
        tx,
        () => tx.upsertMany<Category>('categories', [editable(category)]),
        async () => (await tx.get('categories', category.id)) !== null,
      );
      if (!isKnown) throw new Error(NO_ANSWER);
    }
    if (assigned) await putBackAssigned(tx, assigned.undo);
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
      if (table === 'subtransactions') others.forEach((r) => changed.add(r.transactionId));
    }
  return { changed: changed.size };
}

async function checkPlace(tx: Repository, category: Category, group: CategoryGroup | null): Promise<void> {
  const now = await tx.get<CategoryGroup>('category_groups', category.groupId);
  if (!now && group) throw new UndoRefused(`Its group ${group.name} was deleted meanwhile, so this isn't undone.`);
  const twin = (await tx.list<Category>('categories', { groupId: category.groupId })).find((c) => c.name.toLowerCase() === category.name.toLowerCase());
  if (twin) throw new UndoRefused(`${now?.name ?? 'Its group'} has a new category named ${twin.name}, so this isn't undone.`);
}
