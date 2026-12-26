import { groupBy, inChunks, keptFromCategory, keptFromDelete, type Payment, peopleCategories, sortOut } from '../domain/many';
import type { Category, CategoryGroup, Payee, Transaction } from '../domain/types';
import { countUndone, type Deletion, readKnown, readPayments, removePayments, restoreDeletions, type Undone } from './deletion';
import { ID_WRITE, type Repository, ROW_WRITE } from './repository';
import { editable, must } from './serviceUtils';

// One action on many payments. What it may touch is decided here again, on the rows as they are when it runs.

/**
 * `count` payments are done, and `undo` takes that back; null when there is nothing to take back. On the phone it is all or nothing, and a
 * failure throws. On the web what was done before a request failed stays: `failed` then has the rows that are left.
 */
export type Many<U> = { count: number; undo: U | null; failed: { error: Error; ids: string[] } | null };

/** The rows as they were, the payees that learned the category, as they were, and the categories that the rows had. */
export type CategoryChange = { categoryId: string; rows: Transaction[]; payees: Payee[]; categories: Category[] };

/** The payees take the category for their next payment. Returns those that did, as they were. */
export async function learnPayees(tx: Repository, payeeIds: string[], categoryId: string): Promise<Payee[]> {
  const learners = (await tx.listIn<Payee>('payees', 'id', payeeIds)).filter((p) => p.defaultCategoryId !== categoryId);
  for (const chunk of inChunks(learners, ROW_WRITE)) await tx.upsertMany<Payee>('payees', chunk.map((p) => ({ ...editable(p), defaultCategoryId: categoryId })));
  return learners;
}

/** Runs `write` for one chunk of payments after the other. */
async function each(tx: Repository, ids: string[], chunks: Payment[][], write: (chunk: Payment[]) => Promise<void>): Promise<Pick<Many<never>, 'count' | 'failed'>> {
  let count = 0;
  for (const [i, chunk] of chunks.entries()) {
    try {
      await write(chunk);
    } catch (e) {
      if (!tx.isPiecemeal) throw e;
      const left = new Set(chunks.slice(i).flat(2).map((t) => t.id));
      return { count, failed: { error: e instanceof Error ? e : new Error(String(e)), ids: ids.filter((id) => left.has(id)) } };
    }
    count += chunk.length;
  }
  return { count, failed: null };
}

export function createManyServices(repo: Repository) {
  return {
    /** Deletes the payments of these rows as the form deletes one, except those that keptFromDelete names. */
    deleteMany(ids: string[]): Promise<Many<Deletion[]>> {
      return repo.transaction(async (tx) => {
        const { todo } = sortOut(await readPayments(tx, ids), keptFromDelete);
        const undo: Deletion[] = [];
        if (!todo.length) return { count: 0, undo: null, failed: null };
        const known = await readKnown(tx);
        const done = await each(tx, ids, inChunks(todo, ID_WRITE, (p) => p.length), async (chunk) => {
          undo.push(...(await removePayments(tx, chunk, known)));
        });
        return { ...done, undo: undo.length ? undo : null };
      });
    },

    /** Brings back those payments that can come back, each whole. After an error it can be called again. */
    undoDeletions(deletions: Deletion[]): Promise<Undone> {
      return repo.transaction((tx) => restoreDeletions(tx, deletions));
    },

    /**
     * Gives the payments of these rows a category as the form does: their payees learn it, and a payment that waited for approval is
     * approved. Leaves out those that keptFromCategory names. A reconciled one is changed too: its account doesn't notice.
     */
    changeCategory(ids: string[], categoryId: string): Promise<Many<CategoryChange>> {
      return repo.transaction(async (tx) => {
        const category = await must<Category>(tx, 'categories', categoryId, 'Category');
        if (category.systemKey === 'fx_rate_change') throw new Error("Rate change can't be chosen as a category");
        const payments = await readPayments(tx, ids);
        if (!payments.length) return { count: 0, undo: null, failed: null };
        const { categories } = await readKnown(tx);
        const people = peopleCategories(categories, await tx.list<CategoryGroup>('category_groups'));
        const sorted = sortOut(payments, (p) => keptFromCategory(p, people, category.systemKey === 'rta'));
        const isOther = (t: Transaction) => t.categoryId !== categoryId;
        const todo = sorted.todo.filter(([t]) => isOther(t) || !t.approved);
        // As in the form, first of all: a payee that knows a category too early does no harm.
        const payees = await learnPayees(tx, todo.flatMap(([t]) => (isOther(t) && t.payeeId ? [t.payeeId] : [])), categoryId);
        const rows: Transaction[] = [];
        const done = await each(tx, ids, inChunks(todo, ROW_WRITE), async (chunk) => {
          await tx.upsertMany<Transaction>('transactions', chunk.map(([t]) => ({ ...editable(t), ...(isOther(t) && { categoryId, categorySource: 'manual' as const }), approved: true })));
          rows.push(...chunk.map(([t]) => t));
        });
        const had = new Set(rows.map((t) => t.categoryId));
        return { ...done, undo: rows.length ? { categoryId, rows, payees, categories: categories.filter((c) => had.has(c.id)) } : null };
      });
    },

    /**
     * Gives each row the category that it had, and lets it wait for approval again if it did. What another device wrote since then stays, as
     * does the rest of the row. After an error it can be called again.
     */
    undoCategoryChange({ categoryId, rows, payees, categories }: CategoryChange): Promise<Undone> {
      return repo.transaction(async (tx) => {
        const now = new Map((await tx.listIn<Transaction>('transactions', 'id', rows.map((t) => t.id))).map((t) => [t.id, t]));
        const live = new Set((await tx.list<Category>('categories')).map((c) => c.id));
        const reasons: string[] = [];
        const todo: Transaction[] = [];
        for (const was of rows) {
          const t = now.get(was.id);
          const gone = categories.find((c) => c.id === was.categoryId && !live.has(c.id));
          if (!t) reasons.push('deleted meanwhile.');
          else if (t.kind !== 'normal' || (t.categoryId !== categoryId && t.categoryId !== was.categoryId)) reasons.push('changed on another device meanwhile.');
          else if (t.categoryId !== categoryId) continue; // it has it back already
          else if (gone) reasons.push(`their category ${gone.name} was deleted.`);
          else if (t.categoryId !== was.categoryId || t.categorySource !== was.categorySource || t.approved !== was.approved)
            todo.push({ ...t, categoryId: was.categoryId, categorySource: was.categorySource, approved: was.approved });
        }
        for (const chunk of inChunks(todo, ROW_WRITE)) await tx.upsertMany<Transaction>('transactions', chunk.map((t) => editable(t)));
        const had = groupBy(payees, (p) => p.id);
        const learned = (await tx.listIn<Payee>('payees', 'id', payees.map((p) => p.id))).flatMap((p) => {
          const { defaultCategoryId } = had.get(p.id)![0];
          return p.defaultCategoryId === categoryId && (defaultCategoryId === null || live.has(defaultCategoryId)) ? [{ ...p, defaultCategoryId }] : [];
        });
        for (const chunk of inChunks(learned, ROW_WRITE)) await tx.upsertMany<Payee>('payees', chunk.map((p) => editable(p)));
        return countUndone(rows.length - reasons.length, reasons);
      });
    },
  };
}
