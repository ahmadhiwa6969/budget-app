import { groupBy, keptFromCategory, keptFromDelete, type Payment, peopleCategories, sortOut } from '../domain/many';
import type { Category, CategoryGroup, Payee, Transaction } from '../domain/types';
import { CHANGED, countUndone, type Deletion, readPayments, removePayments, restoreDeletions, type Undone } from './deletion';
import type { Repository } from './repository';
import { must } from './serviceUtils';

// One action on many payments. What it may touch is decided here again, on the rows as they are when it runs.

/** What changeCategory did: the rows and the payees as they were, the categories that the rows had, and the one that they have now. */
export type CategoryChange = { rows: Transaction[]; payees: Payee[]; categories: Category[]; to: string };

/** What an action changes of a payment, and its undo writes back. */
const valuesOf = ({ categoryId, categorySource, approved }: Transaction) => ({ categoryId, categorySource, approved });
const keyOf = (t: Transaction) => JSON.stringify(Object.values(valuesOf(t)));

/** The payees take the category for their next payment. Returns those that didn't have it, as they were. */
export async function learnPayees(tx: Repository, payeeIds: string[], categoryId: string): Promise<Payee[]> {
  const learners = (await tx.listIn<Payee>('payees', 'id', payeeIds)).filter((p) => p.defaultCategoryId !== categoryId);
  await tx.updateMany<Payee>('payees', learners.map((p) => p.id), { defaultCategoryId: categoryId });
  return learners;
}

export function createManyServices(repo: Repository) {
  return {
    /** Deletes the payments of these rows as the form deletes one, except those that keptFromDelete names. */
    deleteMany(ids: string[]): Promise<Deletion[]> {
      return repo.transaction(async (tx) => removePayments(tx, sortOut(await readPayments(tx, ids), keptFromDelete).todo));
    },

    /** Brings back those payments that can come back, each whole. */
    undoDeletions(deletions: Deletion[]): Promise<Undone> {
      return repo.transaction((tx) => restoreDeletions(tx, deletions));
    },

    /**
     * Gives the payments of these rows a category as the form does: their payees learn it, and a payment that waited for approval is
     * approved. Leaves out those that keptFromCategory names. A reconciled one is changed too: its account doesn't notice. Only these
     * columns are written, so that an amount from another device stays.
     */
    changeCategory(ids: string[], categoryId: string): Promise<CategoryChange> {
      return repo.transaction(async (tx) => {
        const category = await must<Category>(tx, 'categories', categoryId, 'Category');
        if (category.systemKey === 'fx_rate_change') throw new Error("Rate change can't be chosen as a category");
        const categories = await tx.list<Category>('categories');
        const people = peopleCategories(categories, await tx.list<CategoryGroup>('category_groups'));
        const isOther = (t: Transaction) => t.categoryId !== categoryId;
        const { todo } = sortOut(await readPayments(tx, ids), (p: Payment) => keptFromCategory(p, people, category.systemKey === 'rta'));
        const rows = todo.flat().filter((t) => isOther(t) || !t.approved);
        const others = rows.filter(isOther);
        const payees = await learnPayees(tx, others.flatMap((t) => t.payeeId ?? []), categoryId);
        await tx.updateMany<Transaction>('transactions', others.map((t) => t.id), { categoryId, categorySource: 'manual', approved: true });
        await tx.updateMany<Transaction>('transactions', rows.filter((t) => !isOther(t)).map((t) => t.id), { approved: true });
        const had = new Set(rows.map((t) => t.categoryId));
        return { rows, payees, categories: categories.filter((c) => had.has(c.id)), to: categoryId };
      });
    },

    /**
     * Gives each row the category that it had, and lets it wait for approval again if it did. What another device wrote since then stays, as
     * does the rest of the row.
     */
    undoCategoryChange({ rows, payees, categories, to }: CategoryChange): Promise<Undone> {
      return repo.transaction(async (tx) => {
        const live = new Set((await tx.list<Category>('categories')).map((c) => c.id));
        const now = new Map((await tx.listIn<Transaction>('transactions', 'id', rows.map((t) => t.id))).map((t) => [t.id, t]));
        const whyNot = (was: Transaction): string | null => {
          const t = now.get(was.id);
          if (!t) return 'deleted meanwhile.';
          if (t.kind !== 'normal' || (t.categoryId !== to && t.categoryId !== was.categoryId)) return CHANGED;
          const gone = categories.find((c) => c.id === was.categoryId && !live.has(c.id));
          return gone && t.categoryId === to ? `their category ${gone.name} was deleted.` : null;
        };
        const reasons = rows.flatMap((was) => whyNot(was) ?? []);
        const todo = rows.filter((was) => !whyNot(was) && now.get(was.id)!.categoryId === to);
        for (const alike of groupBy(todo, keyOf).values()) await tx.updateMany<Transaction>('transactions', alike.map((t) => t.id), valuesOf(alike[0]));

        const learned = new Set((await tx.listIn<Payee>('payees', 'id', payees.map((p) => p.id))).filter((p) => p.defaultCategoryId === to).map((p) => p.id));
        const back = payees.filter((p) => learned.has(p.id) && (p.defaultCategoryId === null || live.has(p.defaultCategoryId)));
        for (const [defaultCategoryId, alike] of groupBy(back, (p) => p.defaultCategoryId))
          await tx.updateMany<Payee>('payees', alike.map((p) => p.id), { defaultCategoryId });
        return countUndone(rows.length - reasons.length, reasons);
      });
    },
  };
}
