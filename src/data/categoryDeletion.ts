import type { Assignment, Category, CategoryGroup, Payee, ScheduledTransaction, Subtransaction, Transaction } from '../domain/types';
import { type Assigned, changeAssigned, putBackAssigned } from './assigned';
import { UndoRefused } from './deletion';
import type { Repository } from './repository';
import { editable, isInflowCategory, must } from './serviceUtils';

// Deleting a category (or merging it into another one, which writes the same), and bringing back exactly what that changed.

/** The rows that name a category, and in which column. */
const USERS = [
  ['transactions', 'categoryId'],
  ['subtransactions', 'categoryId'],
  ['payees', 'defaultCategoryId'],
  // A schedule left on a deleted category could never be entered again.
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
};
/** How many payments stay in the other category's place, for they were changed since. */
export type CategoryBack = { changed: number };

/** Moves transactions, subtransactions, assignments (summed per month), payee defaults and schedules, then deletes. */
export async function removeCategory(tx: Repository, sourceId: string, replacementId: string): Promise<CategoryDeletion> {
  if (!replacementId || replacementId === sourceId) throw new Error('A different replacement category is required');
  const source = await must<Category>(tx, 'categories', sourceId, 'Category');
  const replacement = await must<Category>(tx, 'categories', replacementId, 'Replacement category');
  if (source.systemKey) throw new Error('Cannot delete a system category');
  if (isInflowCategory(replacement)) throw new Error('Ready to Assign / Rate change cannot be a replacement category');

  const rows: CategoryDeletion['rows'] = { transactions: [], subtransactions: [], payees: [], scheduled_transactions: [] };
  const paymentOf: Record<string, string> = {};
  for (const [table, column] of USERS) {
    const found = await tx.list<User>(table, { [column]: sourceId });
    rows[table] = found.map((r) => r.id);
    if (table === 'subtransactions') for (const r of found) paymentOf[r.id] = r.transactionId;
    await tx.updateMany<User>(table, rows[table], { [column]: replacementId });
  }

  const places = await tx.list<Assignment>('assignments', { categoryId: sourceId });
  const months = places.filter((a) => a.amountIqd !== 0).map((a) => a.month);
  const [from, to] = [sourceId, replacementId].map((categoryId) => (month: string) => ({ categoryId, month }));
  const assigned = await changeAssigned(
    tx,
    months.flatMap((month) => [from(month), to(month)]),
    (was) => months.flatMap((month) => [0, was(to(month)) + was(from(month))]),
  );
  await tx.softDeleteMany('assignments', places.map((a) => a.id));
  await tx.softDelete('categories', sourceId);
  return { category: source, group: await tx.get<CategoryGroup>('category_groups', source.groupId), to: replacementId, rows, paymentOf, assigned };
}

/**
 * Brings the category back, its money and all that was in it. Throws UndoRefused when one of the amounts was changed since or its place is
 * gone. Rows that got another category since keep that one.
 */
export async function bringCategoryBack(tx: Repository, { category, group, to, rows, paymentOf, assigned }: CategoryDeletion): Promise<CategoryBack> {
  if (!(await tx.get('categories', category.id))) {
    await checkPlace(tx, category, group);
    await tx.upsert<Category>('categories', editable(category));
  }
  if (assigned) await putBackAssigned(tx, assigned);
  const changed = new Set<string>();
  for (const [table, column] of USERS) {
    const now = await tx.listIn<User>(table, 'id', rows[table]);
    await tx.updateMany<User>(table, now.filter((r) => r[column] === to).map((r) => r.id), { [column]: category.id });
    const others = now.filter((r) => r[column] !== to && r[column] !== category.id);
    if (table === 'transactions') others.forEach((r) => changed.add(r.id));
    if (table === 'subtransactions') {
      others.forEach((r) => changed.add(r.transactionId));
      const live = new Set(now.map((r) => r.id));
      const replaced = rows[table].filter((id) => !live.has(id)).map((id) => paymentOf[id]);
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
