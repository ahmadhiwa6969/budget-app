import { uuidv7 } from 'uuidv7';
import type { Assignment, Category } from '../domain/types';
import { UndoRefused } from './deletion';
import type { Repository, Sent, UpsertInput } from './repository';
import { lookFor, NO_ANSWER, outcomeOf } from './serviceUtils';

// Changing assigned amounts, and putting back exactly those that were there: on both sides of a move or on neither.

type Place = { categoryId: string; month: string };

/** What an action did to assigned amounts. The lists stand side by side with `places`. A place without a row had 0. */
export type Assigned = {
  /** `id`: the row that was there. */
  places: (Place & { id?: string })[];
  was: number[];
  /** What the action left there. */
  left: number[];
  /** Web only, for a write of the action that nobody answered: what it sent, what it was to do, and all this without it. */
  asked?: { sent: Sent[]; write: Assigned; without: Assigned | null };
  /** Web only, the same for the write of an undo; `now` is what it was to replace. */
  undoing?: { sent: Sent[]; now: number[] };
};
/** Web only: `unsure` when the server was gone before it could say whether it is done, `partly` when only the amounts in `undo` are changed. */
export type AssignedDone = { undo: Assigned; failed: null | 'partly' | 'unsure' };

/** The amounts aren't those that the action started from. */
export class Meanwhile extends Error {
  constructor() {
    super('The amounts were changed meanwhile. Please look again.');
  }
}

/** Another device was faster, and what this undo had put back already couldn't be taken away again. */
export class PartlyUndone extends UndoRefused {}

/** How often an action begins anew when another device is faster. */
const TRIES = 3;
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

/** `none`: nothing of it stands, for another device was faster. A list has the places (by their numbers) that are changed, and stayed so. */
type Outcome = 'all' | 'none' | number[] | { sent: Sent[] };

/** One write, whatever the number of places. The server can leave out one of its rows: then the others are put back. */
async function write(tx: Repository, at: Assigned['places'], now: number[], amounts: number[]): Promise<Outcome> {
  const places = at.map((p) => ({ ...p, id: p.id ?? uuidv7() }));
  const changed = places.flatMap((p, i) => (amounts[i] === now[i] ? [] : [{ ...p, amountIqd: amounts[i] }]));
  if (!changed.length) return 'all';
  try {
    const out = await outcomeOf(tx, 'assignments', () => tx.upsertMany<Assignment>('assignments', changed as UpsertInput<Assignment>[]));
    return typeof out === 'object' && 'landed' in out ? await putBackRows(tx, places, out.landed, now) : out;
  } catch (e) {
    if ((e as { code?: string }).code === '23505') return 'none'; // another device has just made one of the rows
    throw e;
  }
}

/** Gives the places whose rows have these ids their amounts of `to`. */
async function putBackRows(tx: Repository, places: Assigned['places'], ids: string[], to: number[]): Promise<'none' | number[]> {
  const isKnown = ids.every((id) => places.some((p) => p.id === id));
  const rows = isKnown ? null : await rowsAt(tx, places);
  const mine = places.flatMap((p, i) => (ids.includes((rows ? rows.get(keyOf(p))?.id : p.id) ?? '') ? [i] : []));
  if (!mine.length) return 'none';
  const back = mine.map((i) => ({ ...places[i], amountIqd: to[i] })) as UpsertInput<Assignment>[];
  const isBack = await outcomeOf(tx, 'assignments', () => tx.upsertMany<Assignment>('assignments', back)).then((out) => out === 'all', () => false);
  return isBack ? 'none' : mine;
}

/**
 * Gives each of `places` the amount that `amountsFor` makes of those that are there. Null when nothing changes. `seen`: the amounts that
 * the owner decided on; throws Meanwhile when they are others by now, or when another device is faster every time.
 */
export async function changeAssigned(
  tx: Repository,
  places: Place[],
  amountsFor: (was: (place: Place) => number) => number[],
  seen?: number[],
): Promise<AssignedDone | null> {
  for (let i = 0; i < TRIES; i++) {
    const rows = await rowsAt(tx, places);
    const was = places.map((p) => rows.get(keyOf(p))?.amountIqd ?? 0);
    if (seen && !isSame(was, seen)) throw new Meanwhile();
    const wasAt = new Map(places.map((p, k) => [keyOf(p), was[k]]));
    const amounts = amountsFor((p) => wasAt.get(keyOf(p)) ?? 0);
    if (isSame(was, amounts)) return null;
    const out = await write(tx, places.map((p) => ({ ...p, ...(rows.has(keyOf(p)) && { id: rows.get(keyOf(p))!.id }) })), was, amounts);
    if (out === 'none') continue;
    const touched = Array.isArray(out) ? out : places.flatMap((_, k) => (was[k] === amounts[k] ? [] : [k]));
    const undo: Assigned = {
      places: touched.map((k) => ({ ...places[k], ...(rows.has(keyOf(places[k])) && { id: rows.get(keyOf(places[k]))!.id }) })),
      was: touched.map((k) => was[k]),
      left: touched.map((k) => amounts[k]),
    };
    if (out === 'all') return { undo, failed: null };
    if (Array.isArray(out)) return { undo, failed: 'partly' };
    return { undo: { ...undo, asked: { sent: out.sent, write: undo, without: null } }, failed: 'unsure' };
  }
  throw new Meanwhile();
}

/** Two actions, one after the other, as one. What another device added in between belongs to what was there before. */
export function joined(first: Assigned | null, { undo: second, failed }: AssignedDone): Assigned {
  if (!first) return second;
  const at = new Map(second.places.map((p, i) => [keyOf(p), i]));
  const others = second.places.map((_, i) => i).filter((i) => !first.places.some((p) => keyOf(p) === keyOf(second.places[i])));
  const both: Assigned = {
    places: [...first.places, ...others.map((i) => second.places[i])],
    was: [...first.was.map((n, k) => (at.has(keyOf(first.places[k])) ? n + second.was[at.get(keyOf(first.places[k]))!] - first.left[k] : n)), ...others.map((i) => second.was[i])],
    left: [...first.left.map((n, k) => (at.has(keyOf(first.places[k])) ? second.left[at.get(keyOf(first.places[k]))!] : n)), ...others.map((i) => second.left[i])],
  };
  return failed === 'unsure' ? { ...both, asked: { ...second.asked!, without: first } } : both;
}

/** What an action did, once the server can be asked. Null when it did nothing. Throws when the server can't be reached. */
export async function settled(tx: Repository, a: Assigned): Promise<Assigned | null> {
  if (!a.asked) return a;
  const { sent, write: last, without } = a.asked;
  const found = await lookFor(tx, 'assignments', sent);
  if (found === 'none') return without;
  if (typeof found === 'object') {
    if ((await putBackRows(tx, last.places, found.landed, last.was)) !== 'none') throw new Error(NO_ANSWER);
    return without;
  }
  const { asked: _asked, ...whole } = a;
  return whole;
}

/** The amounts that putting them back would write over; throws UndoRefused when one of them isn't what the action left there. */
export async function checkAssigned(tx: Repository, { places, was, left }: Assigned, coming: string[] = []): Promise<number[]> {
  const now = await amountsAt(tx, places);
  if (isSame(now, was)) return now;
  const nameOf = async (i: number) => (await tx.getIncludingDeleted<Category>('categories', places[i].categoryId))?.name ?? 'A category';
  const live = new Set([...coming, ...(await tx.listIn<Category>('categories', 'id', places.map((p) => p.categoryId))).map((c) => c.id)]);
  const gone = places.findIndex((p) => !live.has(p.categoryId));
  if (gone >= 0) throw new UndoRefused(`${await nameOf(gone)} was deleted meanwhile, so this isn't undone.`);
  if (isSame(now, left)) return now;
  throw new UndoRefused(`The amount for ${await nameOf(now.findIndex((n, i) => n !== left[i]))} was changed meanwhile, so this isn't undone.`);
}

/**
 * Puts back the amounts that were there, all of them or none. Throws UndoRefused when one was changed since. Another error means that it
 * can be tried again.
 */
export async function putBackAssigned(tx: Repository, assigned: Assigned): Promise<void> {
  if (assigned.undoing) {
    const { sent, now } = assigned.undoing;
    const found = await lookFor(tx, 'assignments', sent);
    if (found === 'all') return;
    if (typeof found === 'object' && (await putBackRows(tx, assigned.places, found.landed, now)) !== 'none') throw new Error(NO_ANSWER);
    delete assigned.undoing;
  }
  const a = await settled(tx, assigned);
  if (!a) return;
  for (let i = 0; i < TRIES; i++) {
    const now = await checkAssigned(tx, a);
    const out = await write(tx, a.places, now, a.was);
    if (out === 'all') return;
    if (out === 'none') continue;
    if (Array.isArray(out)) throw new PartlyUndone(`Only a part of this is undone, for ${await namesOf(tx, a, out)} changed at the same moment. Please look at the amounts.`);
    assigned.undoing = { sent: out.sent, now };
    throw new Error(NO_ANSWER);
  }
  throw new Meanwhile();
}

/** The categories whose amounts were not put back. */
async function namesOf(tx: Repository, { places }: Assigned, back: number[]): Promise<string> {
  const others = places.filter((_, i) => !back.includes(i)).map((p) => p.categoryId);
  const names = await tx.listIn<Category>('categories', 'id', others).catch(() => []);
  return names.map((c) => c.name).join(', ') || 'an amount';
}
