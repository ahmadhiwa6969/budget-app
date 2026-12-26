/**
 * @jest-environment node
 */
// supabase/migrations/0005: all rows of an action, or none.
import { ALL_TABLES } from '../../src/data/repository';
import { type PgServer, pgServer, USER } from '../support/pgServer';

const uuid = (n: number) => `01900000-0000-7000-8000-${String(n).padStart(12, '0')}`;
const [MINE, THEIRS, OTHER_USER, CASH, FOOD, FUEL, GROUP] = [1, 2, 3, 4, 5, 6, 7].map(uuid);
const T0 = '2026-12-20T10:00:00.000Z';
const at = (seconds: number) => new Date(Date.parse(T0) + seconds * 1000).toISOString();
const ms = (iso: string) => Date.parse(iso);

type Row = Record<string, unknown>;
type Writes = { table: string; is_new: boolean; rows: Row[] }[];
type Expected = { rows?: Record<string, Record<string, number | null>>; sets?: unknown[] };

let server: PgServer;
beforeAll(async () => void (server = await pgServer()), 60_000);
afterAll(() => server.close());

const as = async (user: string, role = 'authenticated') => {
  await server.pg.exec('reset role');
  await server.pg.query(`select set_config('request.jwt.claim.sub', $1, false)`, [user]);
  await server.pg.exec(`set role ${role}`);
};
const commit = (expected: Expected, writes: Writes, budget = MINE) =>
  server.pg.query('select commit_changes($1, $2::jsonb, $3::jsonb)', [budget, JSON.stringify(expected), JSON.stringify(writes)]);
const row = async (table: string, id: string) => (await server.pg.query(`select * from ${table} where id = $1`, [id])).rows[0];
const amounts = async () => Object.fromEntries((await server.pg.query('select id, amount_iqd from assignments where not deleted')).rows.map((r) => [r.id, Number(r.amount_iqd)]));

const [A, B] = [uuid(11), uuid(12)];
const assignment = (id: string, category: string, amount: number, updated = T0, budget = MINE) => ({ id, budget_id: budget, updated_at: updated, deleted: false, category_id: category, month: '2026-12', amount_iqd: amount });
/** Takes 40 from A for B. */
const move = (seconds = 60): Writes => [{ table: 'assignments', is_new: false, rows: [{ id: A, updated_at: at(seconds), amount_iqd: 60 }, { id: B, updated_at: at(seconds), amount_iqd: 70 }] }];
const both = { rows: { assignments: { [A]: ms(T0), [B]: ms(T0) } } };

beforeEach(async () => {
  await server.restart();
  await server.pg.exec('reset role');
  await server.pg.query('insert into auth.users (id) values ($1)', [OTHER_USER]);
  await as(OTHER_USER);
  await server.client.rpc('create_budget', { p_id: THEIRS, p_name: 'Theirs' });
  await as(USER);
  await server.client.rpc('create_budget', { p_id: MINE, p_name: 'Mine' });
  await commit({ rows: { assignments: { [A]: null, [B]: null } } }, [{ table: 'assignments', is_new: true, rows: [assignment(A, FOOD, 100), assignment(B, FUEL, 30)] }]);
}, 20_000);

test('it writes new rows and columns of stored ones; the others stay, and the server puts its own time on them', async () => {
  const account = { id: CASH, budget_id: MINE, updated_at: T0, deleted: false, name: 'Cash "ك"', type: 'cash', currency: 'IQD' };
  const category = { id: FOOD, budget_id: MINE, updated_at: T0, deleted: false, group_id: GROUP, name: 'Food', target: { type: 'monthly', amount: 5 } };
  await commit({ rows: { assignments: { [A]: ms(T0) }, accounts: { [CASH]: null }, categories: { [FOOD]: null } } }, [
    { table: 'assignments', is_new: false, rows: [{ id: A, updated_at: at(1), amount_iqd: 7 }] },
    { table: 'accounts', is_new: true, rows: [account] },
    { table: 'categories', is_new: true, rows: [category] },
  ]);
  expect(await row('assignments', A)).toMatchObject({ amount_iqd: 7, category_id: FOOD, month: '2026-12', deleted: false, updated_at: new Date(at(1)) });
  expect(await row('accounts', CASH)).toMatchObject({ name: 'Cash "ك"', closed: false, icon: null });
  expect((await row('categories', FOOD)).target).toEqual({ type: 'monthly', amount: 5 });
  expect((await row('accounts', CASH)).server_updated_at.getTime()).toBeGreaterThan(ms(T0));
});

test.each([
  ['a row has another time', { rows: { assignments: { [A]: ms(T0), [B]: ms(T0) - 1 } } }],
  ['a row that was only read has another time', { rows: { assignments: { [A]: ms(T0), [B]: ms(T0) }, budgets: { [MINE]: 1 } } }],
  ['a row that was read is not there', { rows: { assignments: { ...both.rows.assignments, [uuid(99)]: ms(T0) } } }],
  ['a list has got a row', { ...both, sets: [{ table: 'assignments', where: { category_id: [FOOD] }, count: 0, sum: '0' }] }],
  ['a row of a list has another time', { ...both, sets: [{ table: 'assignments', where: { category_id: [FOOD] }, count: 1, sum: String(ms(T0) - 1) }] }],
])('%s: refused with a code of its own, and nothing is written', async (_name, expected) => {
  await expect(commit(expected, move())).rejects.toMatchObject({ code: 'W0001' });
  expect(await amounts()).toEqual({ [A]: 100, [B]: 30 });
});

test('a row that was not there is there now: refused', async () => {
  await expect(commit({ rows: { assignments: { [A]: null } } }, [{ table: 'assignments', is_new: true, rows: [assignment(A, GROUP, 1, at(60))] }])).rejects.toMatchObject({ code: 'W0001' });
  expect(await amounts()).toEqual({ [A]: 100, [B]: 30 });
});

test('a list as it was read lets it through: several columns, no value, a boolean', async () => {
  const where = { category_id: [FOOD, FUEL], month: ['2026-12', '2027-01'], deleted: ['false'] };
  await commit({ ...both, sets: [
    { table: 'assignments', where, count: 2, sum: String(2 * ms(T0)) },
    { table: 'assignments', where: {}, count: 2, sum: String(2 * ms(T0)) },
    { table: 'payees', where: { default_category_id: [null] }, count: 0, sum: '0' },
  ] }, move());
  expect(await amounts()).toEqual({ [A]: 60, [B]: 70 });
  const payee = { id: CASH, budget_id: MINE, updated_at: T0, deleted: false, name: 'Shop', default_category_id: null };
  await commit({ rows: { payees: { [CASH]: null } } }, [{ table: 'payees', is_new: true, rows: [payee] }]);
  const noCategory = (count: number) => ({ rows: { assignments: { [A]: ms(at(60)) } }, sets: [{ table: 'payees', where: { default_category_id: [null] }, count, sum: String(count * ms(T0)) }] });
  const write: Writes = [{ table: 'assignments', is_new: false, rows: [{ id: A, updated_at: at(90), amount_iqd: 1 }] }];
  await expect(commit(noCategory(0), write)).rejects.toMatchObject({ code: 'W0001' });
  await commit(noCategory(1), write);
});

test('the same call again answers like the first, and writes nothing twice; also when another device has changed one of the rows since', async () => {
  await commit(both, move());
  await commit(both, move());
  expect(await amounts()).toEqual({ [A]: 60, [B]: 70 });
  await server.pg.query('update assignments set amount_iqd = 500, updated_at = $1 where id = $2', [at(120), A]);
  await commit(both, move());
  expect(await amounts()).toEqual({ [A]: 500, [B]: 70 });
});

test('the same call again when every row has been changed since: another code, for nobody can tell', async () => {
  await commit(both, move());
  await server.pg.query('update assignments set amount_iqd = 500, updated_at = $1', [at(120)]);
  await expect(commit(both, move())).rejects.toMatchObject({ code: 'W0002' });
  expect(await amounts()).toEqual({ [A]: 500, [B]: 500 });
});

test('the time alone is no proof: another device whose edits got the same one has not made this call', async () => {
  await server.pg.query('update assignments set amount_iqd = 5, updated_at = $1', [at(60)]);
  await expect(commit(both, move())).rejects.toMatchObject({ code: 'W0002' });
  expect(await amounts()).toEqual({ [A]: 5, [B]: 5 });
});

// One connection can't show that these are needed. What they are for is in commitLocks.test.ts, which runs only where there is a Postgres.
test('it locks the budget and the rows that it checks, and waits for neither longer than the web waits for it', async () => {
  const { rows } = await server.pg.query(`select pg_get_functiondef('public.commit_changes(uuid, jsonb, jsonb)'::regprocedure) as def`);
  expect(rows[0].def).toMatch(/from public\.budgets b where b\.id = p_budget_id for no key update;/);
  expect(rows[0].def).toMatch(/order by t\.id for update of t\)/);
  expect(rows[0].def).toMatch(/SET lock_timeout TO '900ms'/);
});

test('more than 1,000 lists are refused; one with thousands of values is not', async () => {
  const list = { table: 'payees', where: { default_category_id: [FOOD] }, count: 0, sum: '0' };
  await expect(commit({ ...both, sets: Array(1_001).fill(list) }, move())).rejects.toMatchObject({ code: '22023' });
  expect(await amounts()).toEqual({ [A]: 100, [B]: 30 });
  await commit({ ...both, sets: [...Array(999).fill(list), { ...list, where: { default_category_id: Array.from({ length: 5_000 }, (_, i) => uuid(1_000 + i)) } }] }, move());
  expect(await amounts()).toEqual({ [A]: 60, [B]: 70 });
});

test('a failure at the last row takes back the first', async () => {
  const writes: Writes = [...move(), { table: 'accounts', is_new: true, rows: [{ id: CASH, budget_id: MINE, updated_at: T0, name: 'X', type: 'nonsense', currency: 'IQD' }] }];
  await expect(commit({ rows: { ...both.rows, accounts: { [CASH]: null } } }, writes)).rejects.toMatchObject({ code: '23514' });
  expect(await amounts()).toEqual({ [A]: 100, [B]: 30 });
});

test('a second amount for a category and month is refused by the index', async () => {
  await expect(commit({ rows: { assignments: { [CASH]: null } } }, [{ table: 'assignments', is_new: true, rows: [assignment(CASH, FOOD, 1)] }])).rejects.toMatchObject({ code: '23505' });
});

describe('a call that is wrong in itself writes nothing', () => {
  const one = (change: Row, more: Partial<Writes[0]> = {}): Writes => [{ table: 'assignments', is_new: false, rows: [{ id: A, updated_at: at(60), amount_iqd: 1, ...change }], ...more }];
  test.each<[string, Expected, Writes]>([
    ['an unknown table', { rows: { budget_members: { [A]: null } } }, [{ table: 'budget_members', is_new: true, rows: [{ id: A, updated_at: T0, budget_id: MINE }] }]],
    ['an unknown table that is only read', { ...both, rows: { ...both.rows, budget_members: {} } }, move()],
    ['an unknown table in a list', { ...both, sets: [{ table: 'auth.users', where: {}, count: 1, sum: '0' }] }, move()],
    ['no table', both, [{ ...move()[0], table: undefined as unknown as string }]],
    ['an unknown column', both, one({ nonsense: 1 })],
    ["the server's own column", both, one({ server_updated_at: T0 })],
    ['a row without its time as read', { rows: { assignments: { [B]: ms(T0) } } }, one({})],
    ['a new row that is said to be there', both, one({}, { is_new: true })],
    ['a stored row that is said to be new', { rows: { assignments: { [uuid(98)]: null } } }, one({ id: uuid(98) })],
    ['a row of another budget', both, one({ budget_id: THEIRS })],
    ['a time that is not after the stored one', both, one({ updated_at: T0 })],
    ['no time', both, [{ table: 'assignments', is_new: false, rows: [{ id: A, amount_iqd: 1 }] }]],
    ['no id', both, [{ table: 'assignments', is_new: false, rows: [{ updated_at: at(60), amount_iqd: 1 }] }]],
    ['rows with other columns than the first', both, [{ table: 'assignments', is_new: false, rows: [{ id: A, updated_at: at(60), amount_iqd: 1 }, { id: B, updated_at: at(60), month: '2027-01' }] }]],
    ['the same row twice', both, [{ table: 'assignments', is_new: false, rows: [{ id: A, updated_at: at(60), amount_iqd: 1 }, { id: A, updated_at: at(60), amount_iqd: 2 }] }]],
  ])('%s', async (_name, expected, writes) => {
    await expect(commit(expected, writes)).rejects.toMatchObject({ code: '22023' });
    expect(await amounts()).toEqual({ [A]: 100, [B]: 30 });
  });
  test('an unknown column in a list', async () => {
    await expect(commit({ ...both, sets: [{ table: 'assignments', where: { 'id or true': ['1'] }, count: 1, sum: '0' }] }, move())).rejects.toMatchObject({ code: '42703' });
  });
});

describe('who may', () => {
  test("another user's budget: neither read nor written, whatever the rows say", async () => {
    await as(OTHER_USER);
    await expect(commit(both, move())).rejects.toMatchObject({ code: '42501' });
    // In a budget of their own, a row of mine is not there; and its id can't be taken.
    await expect(commit(both, move(), THEIRS)).rejects.toMatchObject({ code: 'W0001' });
    await expect(commit({ rows: { assignments: { [A]: null } } }, [{ table: 'assignments', is_new: true, rows: [assignment(A, FOOD, 1, at(60), THEIRS)] }], THEIRS)).rejects.toMatchObject({ code: '23505' });
    await as(USER);
    expect(await amounts()).toEqual({ [A]: 100, [B]: 30 });
  });
  test('nobody without a login, and nobody who is not a member of any budget', async () => {
    await as('', 'anon');
    await expect(commit(both, move())).rejects.toMatchObject({ code: '42501' });
    await as('');
    await expect(commit(both, move())).rejects.toMatchObject({ code: '42501' });
  });
  test('it runs with the rights of the caller and finds nothing by a search path', async () => {
    await server.pg.exec('reset role');
    const { rows } = await server.pg.query(`select prosecdef, proconfig, proacl::text as acl from pg_proc where proname = 'commit_changes'`);
    expect(rows).toMatchObject([{ prosecdef: false, proconfig: ['search_path=""', 'lock_timeout=900ms'] }]);
    expect(rows[0].acl).toContain('authenticated=X');
    expect(rows[0].acl).not.toMatch(/anon=|[{,]=X/);
  });
});

test('each table of the app can be written, and only what the app writes', async () => {
  for (const table of ALL_TABLES) await commit({ rows: { ...both.rows, [table]: { ...(table === 'assignments' ? both.rows.assignments : {}) } } }, []);
  expect(await amounts()).toEqual({ [A]: 100, [B]: 30 });
});

test('the migration can be applied twice', async () => {
  const { readFileSync } = jest.requireActual<typeof import('fs')>('fs');
  await server.pg.exec('reset role');
  await server.pg.exec(readFileSync('supabase/migrations/0005_commit_changes.sql', 'utf8'));
});
