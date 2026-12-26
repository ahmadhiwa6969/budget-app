import type { Assignment, Category } from '../domain/types';
import { UndoRefused } from './deletion';
import type { Repository, UpsertInput } from './repository';
import { isWritten, NO_ANSWER } from './serviceUtils';

// Changing assigned amounts, and putting back exactly those that were there.

type Place = { categoryId: string; month: string };

/**
 * What an action did to assigned amounts. The lists stand side by side with `places`. A place without a row had 0. All amounts of an
 * action are one write, on the web too, so they are all there or none.
 */
export type Assigned = {
  /** `id`: the row that was there. */
  places: (Place & { id?: string })[];
  was: number[];
  /** What it left there. Web only: more than one when it was tried again while nobody knew what became of the time before. */
  left: number[][];
};
/** `isUnsure`, web only: the server was gone before it could say whether it is done. The action can then be called again with this. */
export type AssignedDone = { undo: Assigned; isUnsure: boolean };

const keyOf = ({ categoryId, month }: Place) => `${categoryId}|${month}`;
const isSame = (a: number[], b: number[]) => a.every((n, i) => n === b[i]);

async function rowsAt(tx: Repository, places: Place[]): Promise<Map<string, Assignment>> {
  const rows = await tx.listIn<Assignment>('assignments', 'categoryId', places.map((p) => p.categoryId));
  return new Map(rows.map((a) => [keyOf(a), a]));
}
const amountsAt = async (tx: Repository, places: Place[]): Promise<number[]> => {
  const rows = await rowsAt(tx, places);
  return places.map((p) => rows.get(keyOf(p))?.amountIqd ?? 0);
};

/** One write, whatever the number of places. False: nobody knows whether it happened. */
function write(tx: Repository, places: Assigned['places'], now: number[], amounts: number[]): Promise<boolean> {
  const changed = places.flatMap((p, i) => (amounts[i] === now[i] ? [] : [{ ...p, amountIqd: amounts[i] }]));
  if (!changed.length) return Promise.resolve(true);
  return isWritten(
    tx,
    () => tx.upsertMany<Assignment>('assignments', changed as UpsertInput<Assignment>[]),
    async () => (await amountsAt(tx, changed)).some((n, i) => n === changed[i].amountIqd),
  );
}

/**
 * Gives each of `places` the amount that `amountsFor` makes of those that are there. With `earlier`, whose answer was lost, all is as if
 * that had never been tried. Null when nothing changes.
 */
export async function changeAssigned(
  tx: Repository,
  places: Place[],
  amountsFor: (was: (place: Place) => number) => number[],
  earlier?: AssignedDone | null,
): Promise<AssignedDone | null> {
  const before = earlier?.undo;
  const known = new Set(before?.places.map(keyOf));
  const others = places.filter((p) => !known.has(keyOf(p)));
  const rows = await rowsAt(tx, [...(before?.places ?? []), ...others]);
  const amountNow = (p: Place) => rows.get(keyOf(p))?.amountIqd ?? 0;
  if (before) {
    const now = before.places.map(amountNow);
    if (![before.was, ...before.left].some((amounts) => isSame(now, amounts))) throw new Error('The amounts were changed meanwhile. Please close this and look again.');
  }
  const all = [...(before?.places ?? []), ...others.map((p) => ({ ...p, ...(rows.has(keyOf(p)) && { id: rows.get(keyOf(p))!.id }) }))];
  const was = [...(before?.was ?? []), ...others.map(amountNow)];
  const wasAt = new Map(all.map((p, i) => [keyOf(p), was[i]]));
  const wanted = amountsFor((p) => wasAt.get(keyOf(p)) ?? 0);
  const wantedAt = new Map(places.map((p, i) => [keyOf(p), wanted[i]]));
  const amounts = all.map((p, i) => wantedAt.get(keyOf(p)) ?? was[i]);

  const isKnown = await write(tx, all, all.map(amountNow), amounts);
  if (isKnown && isSame(amounts, was)) return null;
  const isTouched = all.map((_, i) => !isKnown || amounts[i] !== was[i]);
  const pick = <T>(list: T[]) => list.filter((_, i) => isTouched[i]);
  // The places that came later had their own amounts in what was left before.
  const left = isKnown ? [] : (before?.left ?? []).map((l) => [...l, ...was.slice(l.length)]);
  return { undo: { places: pick(all), was: pick(was), left: [...left, amounts].map(pick) }, isUnsure: !isKnown };
}

/** The amounts that putting them back would write over; throws UndoRefused when one of them isn't what the action left there. */
export async function checkAssigned(tx: Repository, { places, was, left }: Assigned, coming: string[] = []): Promise<number[]> {
  const now = await amountsAt(tx, places);
  if (isSame(now, was)) return now;
  const nameOf = async (i: number) => (await tx.getIncludingDeleted<Category>('categories', places[i].categoryId))?.name ?? 'A category';
  const live = new Set([...coming, ...(await tx.listIn<Category>('categories', 'id', places.map((p) => p.categoryId))).map((c) => c.id)]);
  const gone = places.findIndex((p) => !live.has(p.categoryId));
  if (gone >= 0) throw new UndoRefused(`${await nameOf(gone)} was deleted meanwhile, so this isn't undone.`);
  if (left.some((amounts) => isSame(now, amounts))) return now;
  const last = left[left.length - 1];
  throw new UndoRefused(`The amount for ${await nameOf(now.findIndex((n, i) => n !== last[i]))} was changed meanwhile, so this isn't undone.`);
}

/**
 * Puts back the amounts that were there, all of them or none. Throws UndoRefused when one was changed since. Another error means that it
 * can be tried again.
 */
export async function putBackAssigned(tx: Repository, assigned: Assigned, coming?: string[]): Promise<void> {
  const now = await checkAssigned(tx, assigned, coming);
  if (!(await write(tx, assigned.places, now, assigned.was))) throw new Error(NO_ANSWER);
}
