import type { Assignment, Category } from '../domain/types';
import { UndoRefused } from './deletion';
import type { Repository, UpsertInput } from './repository';

// Changing assigned amounts, and putting back exactly those that were there: on both sides of a move or on neither.

type Place = { categoryId: string; month: string };

/** What an action did to assigned amounts. The lists stand side by side. A place without a row had 0. */
export type Assigned = {
  /** `id`: the row that was there. It comes back when it is gone by then. */
  places: (Place & { id?: string })[];
  was: number[];
  /** What the action left there. */
  left: number[];
};

/** The amounts aren't those that the action started from. */
export class Meanwhile extends Error {
  constructor() {
    super('The amounts were changed meanwhile. Please look again.');
  }
}

const keyOf = ({ categoryId, month }: Place) => `${categoryId}|${month}`;
const isSame = (a: number[], b: number[]) => a.every((n, i) => n === b[i]);

async function readAt(tx: Repository, places: Place[]): Promise<{ rows: (Assignment | undefined)[]; amounts: number[] }> {
  const found = new Map((await tx.listIn<Assignment>('assignments', 'categoryId', places.map((p) => p.categoryId))).map((a) => [keyOf(a), a]));
  const rows = places.map((p) => found.get(keyOf(p)));
  return { rows, amounts: rows.map((a) => a?.amountIqd ?? 0) };
}

async function write(tx: Repository, places: Assigned['places'], now: number[], amounts: number[]): Promise<void> {
  const rows = places.flatMap((p, i) => (amounts[i] === now[i] ? [] : [{ ...p, amountIqd: amounts[i] }]));
  await tx.upsertMany<Assignment>('assignments', rows as UpsertInput<Assignment>[]);
}

/**
 * Gives each of `places` the amount that `amountsFor` makes of those that are there. Null when nothing changes. `seen`: the amounts that
 * the owner decided on; throws Meanwhile when they are others by now.
 */
export async function changeAssigned(
  tx: Repository,
  places: Place[],
  amountsFor: (was: (place: Place) => number) => number[],
  seen?: number[],
): Promise<Assigned | null> {
  const { rows, amounts: was } = await readAt(tx, places);
  if (seen && !isSame(was, seen)) throw new Meanwhile();
  const wasAt = new Map(places.map((p, i) => [keyOf(p), was[i]]));
  const amounts = amountsFor((p) => wasAt.get(keyOf(p)) ?? 0);
  if (isSame(was, amounts)) return null;
  await write(tx, places, was, amounts);
  const changed = places.flatMap((_, i) => (was[i] === amounts[i] ? [] : [i]));
  return { places: changed.map((i) => ({ ...places[i], ...(rows[i] && { id: rows[i].id }) })), was: changed.map((i) => was[i]), left: changed.map((i) => amounts[i]) };
}

/** Puts back the amounts that were there, all of them or none. Throws UndoRefused when one was changed since. */
export async function putBackAssigned(tx: Repository, { places, was, left }: Assigned): Promise<void> {
  const { amounts: now } = await readAt(tx, places);
  if (isSame(now, was)) return;
  const nameOf = async (i: number) => (await tx.getIncludingDeleted<Category>('categories', places[i].categoryId))?.name ?? 'A category';
  const live = new Set((await tx.listIn<Category>('categories', 'id', places.map((p) => p.categoryId))).map((c) => c.id));
  const gone = places.findIndex((p) => !live.has(p.categoryId));
  if (gone >= 0) throw new UndoRefused(`${await nameOf(gone)} was deleted meanwhile, so this isn't undone.`);
  const other = now.findIndex((n, i) => n !== left[i]);
  if (other >= 0) throw new UndoRefused(`The amount for ${await nameOf(other)} was changed meanwhile, so this isn't undone.`);
  await write(tx, places, now, was);
}
