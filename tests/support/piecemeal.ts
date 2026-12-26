import { uuidv7 } from 'uuidv7';
import { isoMs, Overtaken, type Repository, type TableName, Unanswered } from '../../src/data/repository';

type Row = Record<string, any> & { id?: string };
type Stored = { id: string; updatedAt: string; deleted: boolean };
/** What the server says to a write that it refuses. */
type Refusal = { message: string; code?: string; status?: number };

/**
 * A repository as the web has it: without transactions, on a connection that can go. Write number `cut.at` fails, before it reached
 * the server or, with `isWritten`, after it: then only its answer is lost. With `refusal` the server answers it with that error instead,
 * and writes nothing. While `cut.isDown`, nothing can be read or written. With `goesDown` the connection is gone from then on.
 * Another device: `before` runs when write number n is on its way, and `meanwhile` when it has reached the server.
 * The next write reaches the server only when `cut.held` ends.
 * As on the server, a row that another device wrote while a write was on its way is newer and stays (lww_guard), and a second live
 * assignment for a category and month is refused (assignments_category_month_uq).
 */
export function piecemeal(repo: Repository) {
  const cut = {
    at: Infinity, isWritten: false, n: 0, isDown: false, goesDown: false,
    refusal: null as Refusal | null,
    held: null as Promise<void> | null,
    before: null as ((n: number) => Promise<unknown>) | null,
    meanwhile: null as ((n: number) => Promise<unknown>) | null,
  };
  const answer = <A extends unknown[], R>(fn: (...a: A) => Promise<R>) => async (...a: A) => {
    if (cut.isDown) throw new Error('no answer');
    return fn(...a);
  };
  const stored = (table: TableName, id: string) => repo.getIncludingDeleted<Stored>(table, id);
  const liveAssignment = async (r: Row) => (await repo.list<Stored & Row>('assignments', { categoryId: r.categoryId, month: r.month } as Partial<Stored & Row>))[0];

  /** One request. `run` writes the rows with the ids it gets. Returns the ids of those that were written. */
  const request = answer(async (table: TableName, ids: string[], run: (ids: string[]) => Promise<unknown>, isTaken?: () => Promise<boolean>): Promise<string[]> => {
    // The clock of this device is behind: what is written after this moment is newer.
    const asked = new Map(await Promise.all(ids.map(async (id) => [id, isoMs((await stored(table, id))?.updatedAt)] as const)));
    const sent = new Map(ids.map((id) => [id, new Date(asked.get(id)!).toISOString()]));
    const lost = () => new Unanswered('no answer', [...sent].map(([id, updatedAt]) => ({ id, updatedAt })));
    const n = ++cut.n;
    const isCut = n === cut.at;
    const { held } = cut;
    cut.held = null;
    if (held) await held;
    await cut.before?.(n);
    if (isCut && cut.goesDown) cut.isDown = true;
    if (isCut && cut.refusal) throw Object.assign(new Error(cut.refusal.message), cut.refusal);
    if (isCut && !cut.isWritten) {
      // Newer than what the row was, older than what another device wrote since.
      for (const id of ids) if (isoMs((await stored(table, id).catch(() => null))?.updatedAt) === asked.get(id)) sent.set(id, new Date(asked.get(id)! + 1).toISOString());
      throw lost();
    }
    if (await isTaken?.()) throw Object.assign(new Error('duplicate key value violates unique constraint "assignments_category_month_uq"'), { code: '23505', status: 409 });
    const landed: string[] = [];
    for (const id of ids) if (isoMs((await stored(table, id))?.updatedAt) <= asked.get(id)!) landed.push(id);
    if (landed.length) await run(landed);
    for (const id of landed) sent.set(id, (await stored(table, id))?.updatedAt ?? sent.get(id)!);
    await cut.meanwhile?.(n);
    if (isCut) throw lost();
    return landed;
  });
  async function upsertMany(table: TableName, rows: Row[]): Promise<Row[]> {
    if (!rows.length) return [];
    if (cut.isDown) throw new Error('no answer');
    const isAssigned = table === 'assignments';
    const whole = await Promise.all(
      rows.map(async (r) => ({ ...r, id: (isAssigned && (await liveAssignment(r))?.id) || (table === 'budgets' ? ((await repo.list<Stored>('budgets'))[0]?.id ?? 'budget') : (r.id ?? uuidv7())) })),
    );
    let saved: Row[] = [];
    const isTaken = async () => (await Promise.all(whole.map(async (r) => { const live = await liveAssignment(r); return live !== undefined && live.id !== r.id; }))).some(Boolean);
    const landed = await request(table, whole.map((r) => r.id), async (ids) => void (saved = await repo.upsertMany<Row>(table, whole.filter((r) => ids.includes(r.id)) as never)), isAssigned ? isTaken : undefined);
    if (landed.length < whole.length) throw new Overtaken(landed);
    return saved;
  }
  /** Of a change that leaves the rest of the row, the web sends what was overtaken again. */
  async function change(table: TableName, ids: string[], run: (ids: string[]) => Promise<unknown>): Promise<void> {
    let left = ids;
    for (let i = 0; i < 3 && left.length; i++) {
      const landed = await request(table, left, run);
      left = left.filter((id) => !landed.includes(id));
    }
    if (left.length) throw new Overtaken(ids.filter((id) => !left.includes(id)));
  }

  const listeners = new Set<Parameters<Repository['onChange']>[0]>();
  const self: Repository = {
    ...repo,
    list: answer(repo.list) as Repository['list'],
    listIn: answer(repo.listIn as (...a: unknown[]) => Promise<unknown>) as Repository['listIn'],
    get: answer(repo.get) as Repository['get'],
    getIncludingDeleted: answer(repo.getIncludingDeleted) as Repository['getIncludingDeleted'],
    existingIds: answer(repo.existingIds),
    stampsOf: answer(async (table: TableName, ids: string[]) => new Map((await Promise.all(ids.map((id) => stored(table, id)))).flatMap((r) => (r ? [[r.id, r.updatedAt] as const] : [])))),
    upsert: (async (table: TableName, row: Row) => (await upsertMany(table, [row]))[0]) as Repository['upsert'],
    upsertMany: upsertMany as Repository['upsertMany'],
    softDelete: (table, id) => change(table, [id], (ids) => repo.softDeleteMany(table, ids)),
    softDeleteMany: (table, ids) => change(table, ids, (some) => repo.softDeleteMany(table, some)),
    updateMany: ((table: TableName, ids: string[], values: Row) => change(table, ids, (some) => repo.updateMany<Row>(table, some, values))) as Repository['updateMany'],
    transaction: (fn) => fn(self),
    onChange(cb) {
      listeners.add(cb);
      const off = repo.onChange(cb);
      return () => {
        listeners.delete(cb);
        off();
      };
    },
    isPiecemeal: true,
  };
  /** As the web does each minute: everything is read again. */
  const refresh = () => (['accounts', 'category_groups', 'categories', 'transactions', 'payees', 'scheduled_transactions', 'subtransactions', 'assignments'] as const).forEach((t) => listeners.forEach((cb) => cb(t)));
  self.refresh = refresh;
  return { repo: self, cut, refresh };
}
