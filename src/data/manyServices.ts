import { groupBy, inChunks, keptFromCategory, keptFromDelete, type Payment, peopleCategories, sortOut } from '../domain/many';
import type { Category, CategoryGroup, Payee, Transaction } from '../domain/types';
import { CHANGED, countUndone, type Deletion, readKnown, readPayments, removePayments, restoreDeletions, stillGone, type Undone } from './deletion';
import { ID_WRITE, type Repository, ROW_WRITE } from './repository';
import { editable, isWritten, must, NO_ANSWER } from './serviceUtils';

// One action on many payments. What it may touch is decided here again, on the rows as they are when it runs.

/**
 * `count` payments are done, and `undo` takes that back; null when there is nothing to take back. On the phone it is all or nothing, and a
 * failure throws. On the web what was done before a request failed stays, and `failed` has the `left` payments: their rows among those
 * asked for, and how many of them may be done all the same, because the server was gone before it could say so. Those are in `undo` too.
 * The action can then be called with this as `earlier`, and does the rest: its answer stands for both.
 */
export type Many<U> = { count: number; undo: U | null; failed: Failed | null };
type Failed = { ids: string[]; left: number; unsure: number };

/** A row as it was before the first change, and the categories that it was given since. */
type Changed<T> = { was: T; to: string[] };
/** The rows, the payees that learned the category, and the categories that the rows had. */
export type CategoryChange = { rows: Changed<Transaction>[]; payees: Changed<Payee>[]; categories: Category[] };
type Changes<T> = Map<string, Changed<T>>;

function remember<T extends { id: string }>(changes: Changes<T>, rows: T[], categoryId: string): void {
  for (const row of rows) {
    const earlier = changes.get(row.id);
    changes.set(row.id, { was: earlier?.was ?? row, to: [...(earlier?.to ?? []), categoryId] });
  }
}
const changesOf = <T extends { id: string }>(list: Changed<T>[] = []): Changes<T> => new Map(list.map((c) => [c.was.id, c]));
const isGiven = <T>({ to }: Changed<T>, categoryId: string | null) => categoryId !== null && to.includes(categoryId);
/** What an action changes of a payment, and its undo writes back. */
const valuesOf = ({ categoryId, categorySource, approved }: Transaction) => ({ categoryId, categorySource, approved });
const keyOf = (t: Transaction) => JSON.stringify(Object.values(valuesOf(t)));

/** The payees take the category for their next payment. `before` gets those that will, as they are, before they are written. */
export async function learnPayees(tx: Repository, payeeIds: string[], categoryId: string, before?: (payees: Payee[]) => void): Promise<void> {
  const learners = (await tx.listIn<Payee>('payees', 'id', payeeIds)).filter((p) => p.defaultCategoryId !== categoryId);
  for (const chunk of inChunks(learners, ROW_WRITE)) {
    before?.(chunk);
    const isKnown = await isWritten(
      tx,
      () => tx.upsertMany<Payee>('payees', chunk.map((p) => ({ ...editable(p), defaultCategoryId: categoryId }))),
      async () => (await tx.listIn<Payee>('payees', 'id', chunk.map((p) => p.id))).some((p) => p.defaultCategoryId === categoryId),
    );
    if (!isKnown) throw new Error(NO_ANSWER);
  }
}

const leftOf = (ids: string[], left: Payment[], unsure = 0): Failed => {
  const rows = new Set(left.flat().map((t) => t.id));
  return { ids: ids.filter((id) => rows.has(id)), left: left.length, unsure };
};

/** Runs `write` for one chunk of payments after the other. It returns of how many it isn't known whether they are done. */
async function each(tx: Repository, ids: string[], chunks: Payment[][], write: (chunk: Payment[]) => Promise<number>): Promise<Failed | null> {
  for (const [i, chunk] of chunks.entries()) {
    let unsure = 0;
    try {
      unsure = await write(chunk);
      if (!unsure) continue;
    } catch (e) {
      if (!tx.isPiecemeal) throw e;
    }
    return leftOf(ids, chunks.slice(i).flat(), unsure);
  }
  return null;
}

/** The payments as they are now. On the web another device can have changed them since they were read. */
const asNow = (tx: Repository, payments: Payment[]): Promise<Payment[]> | Payment[] =>
  tx.isPiecemeal ? readPayments(tx, payments.flat().map((t) => t.id)) : payments;

export function createManyServices(repo: Repository) {
  return {
    /** Deletes the payments of these rows as the form deletes one, except those that keptFromDelete names. */
    deleteMany(ids: string[], earlier?: Many<Deletion[]> | null): Promise<Many<Deletion[]>> {
      return repo.transaction(async (tx) => {
        const undo = await stillGone(tx, earlier?.undo ?? []);
        const { todo } = sortOut(await readPayments(tx, ids), keptFromDelete);
        const known = todo.length ? await readKnown(tx) : { accounts: [], categories: [] };
        const failed = await each(tx, ids, inChunks(todo, ID_WRITE, (p) => p.length), async (chunk) => {
          const now = sortOut(await asNow(tx, chunk), keptFromDelete).todo;
          if (!now.length) return 0;
          const deletions = await removePayments(tx, now, known);
          undo.push(...deletions);
          return deletions.filter((d) => d.isUnsure).length;
        });
        return { count: undo.length - (failed?.unsure ?? 0), undo: undo.length ? undo : null, failed };
      });
    },

    /** Brings back those payments that can come back, each whole. After an error it can be called again. */
    undoDeletions(deletions: Deletion[]): Promise<Undone> {
      return repo.transaction((tx) => restoreDeletions(tx, deletions));
    },

    /**
     * Gives the payments of these rows a category as the form does: their payees learn it, and a payment that waited for approval is
     * approved. Leaves out those that keptFromCategory names. A reconciled one is changed too: its account doesn't notice. Only these
     * columns are written, so that an amount from another device stays.
     */
    changeCategory(ids: string[], categoryId: string, earlier?: Many<CategoryChange> | null): Promise<Many<CategoryChange>> {
      return repo.transaction(async (tx) => {
        const category = await must<Category>(tx, 'categories', categoryId, 'Category');
        if (category.systemKey === 'fx_rate_change') throw new Error("Rate change can't be chosen as a category");
        let rows = changesOf(earlier?.undo ? await stillChanged(tx, earlier.undo.rows) : []);
        const payees = changesOf(earlier?.undo?.payees);
        const { categories } = await readKnown(tx);
        const people = peopleCategories(categories, await tx.list<CategoryGroup>('category_groups'));
        const isOther = ([t]: Payment) => t.categoryId !== categoryId;
        const wanted = (payments: Payment[]) =>
          sortOut(payments, (p) => keptFromCategory(p, people, category.systemKey === 'rta')).todo.filter((p) => isOther(p) || !p[0].approved);
        const answer = (failed: Failed | null): Many<CategoryChange> => {
          const had = new Set([...rows.values()].map((c) => c.was.categoryId));
          const were = new Map([...categories, ...(earlier?.undo?.categories ?? [])].map((c) => [c.id, c]));
          const undo = { rows: [...rows.values()], payees: [...payees.values()], categories: [...were.values()].filter((c) => had.has(c.id)) };
          return { count: rows.size - (failed?.unsure ?? 0), undo: rows.size || payees.size ? undo : null, failed };
        };

        const todo = wanted(await readPayments(tx, ids));
        const others = todo.filter(isOther);
        try {
          // As in the form, first of all: a payee that knows a category too early does no harm.
          await learnPayees(tx, others.flatMap(([t]) => t.payeeId ?? []), categoryId, (before) => remember(payees, before, categoryId));
        } catch (e) {
          if (!tx.isPiecemeal) throw e;
          return answer(leftOf(ids, todo));
        }
        const give = (values: Partial<Transaction>) => async (chunk: Payment[]) => {
          const now = wanted(await asNow(tx, chunk)).flat();
          if (!now.length) return 0;
          const before = new Map(rows);
          remember(rows, now, categoryId);
          const nowIds = now.map((t) => t.id);
          try {
            const isKnown = await isWritten(
              tx,
              () => tx.updateMany<Transaction>('transactions', nowIds, { ...values, approved: true }),
              async () => (await tx.listIn<Transaction>('transactions', 'id', nowIds)).some((t) => t.categoryId === categoryId && t.approved),
            );
            return isKnown ? 0 : now.length;
          } catch (e) {
            rows = before;
            throw e;
          }
        };
        const setCategory = give({ categoryId, categorySource: 'manual' });
        const approve = give({});
        const chunks = [others, todo.filter((p) => !isOther(p))].flatMap((list) => inChunks(list, ID_WRITE));
        return answer(await each(tx, ids, chunks, (chunk) => (isOther(chunk[0]) ? setCategory : approve)(chunk)));
      });
    },

    /**
     * Gives each row the category that it had, and lets it wait for approval again if it did. What another device wrote since then stays, as
     * does the rest of the row. After an error it can be called again.
     */
    undoCategoryChange({ rows, payees, categories }: CategoryChange): Promise<Undone> {
      return repo.transaction(async (tx) => {
        const live = new Set((await tx.list<Category>('categories')).map((c) => c.id));
        const reasons = new Map<string, string>();
        /** Those that still have to be written, with reasons for those that can't be. */
        const look = async (changes: Changed<Transaction>[]) => {
          const now = new Map((await tx.listIn<Transaction>('transactions', 'id', changes.map((c) => c.was.id))).map((t) => [t.id, t]));
          const why = (c: Changed<Transaction>): string | null => {
            const t = now.get(c.was.id);
            if (!t) return 'deleted meanwhile.';
            if (t.kind !== 'normal' || (!isGiven(c, t.categoryId) && t.categoryId !== c.was.categoryId)) return CHANGED;
            const gone = categories.find((x) => x.id === c.was.categoryId && !live.has(x.id));
            return gone && isGiven(c, t.categoryId) ? `their category ${gone.name} was deleted.` : null;
          };
          return changes.filter((c) => {
            const reason = why(c);
            if (reason) reasons.set(c.was.id, reason);
            const t = now.get(c.was.id);
            return !reason && isGiven(c, t!.categoryId) && keyOf(t!) !== keyOf(c.was);
          });
        };
        for (const alike of groupBy(await look(rows), (c) => keyOf(c.was)).values())
          for (const chunk of inChunks(alike, ID_WRITE)) {
            const todo = tx.isPiecemeal ? await look(chunk) : chunk;
            await tx.updateMany<Transaction>('transactions', todo.map((c) => c.was.id), valuesOf(chunk[0].was));
          }
        const had = changesOf(payees);
        const learned = (await tx.listIn<Payee>('payees', 'id', [...had.keys()])).flatMap((p) => {
          const { was, to } = had.get(p.id)!;
          const isStill = p.defaultCategoryId !== null && to.includes(p.defaultCategoryId);
          return isStill && (was.defaultCategoryId === null || live.has(was.defaultCategoryId)) ? [{ ...p, defaultCategoryId: was.defaultCategoryId }] : [];
        });
        for (const chunk of inChunks(learned, ROW_WRITE)) await tx.upsertMany<Payee>('payees', chunk.map((p) => editable(p)));
        return countUndone(rows.length - reasons.size, [...reasons.values()]);
      });
    },
  };
}

/** Those that are as an action left them. The others were never changed, or not by it alone. */
async function stillChanged(tx: Repository, changes: Changed<Transaction>[]): Promise<Changed<Transaction>[]> {
  const now = new Map((await tx.listIn<Transaction>('transactions', 'id', changes.map((c) => c.was.id))).map((t) => [t.id, t]));
  return changes.filter((c) => {
    const t = now.get(c.was.id);
    return t !== undefined && isGiven(c, t.categoryId) && keyOf(t) !== keyOf(c.was);
  });
}
