/**
 * @jest-environment node
 */
import { readdirSync, readFileSync } from 'fs';
import { startPglite, type TestPg } from '../support/pglite';
import { STORAGE_SCHEMA } from '../support/storageSchema';

const ALICE = '01900000-0000-7000-8000-00000000000a';
const BOB = '01900000-0000-7000-8000-00000000000b';
const HERS = '01900000-0000-7000-8000-0000000000a1';
const HIS = '01900000-0000-7000-8000-0000000000b1';
const P1 = '01900000-0000-7000-8000-000000000001';
const P2 = '01900000-0000-7000-8000-000000000002';
const MIGRATIONS = readdirSync('supabase/migrations').sort();
const read = (f: string) => readFileSync(`supabase/migrations/${f}`, 'utf8');
const RECEIPTS = MIGRATIONS.find((f) => f.includes('receipts'));

let db: TestPg;
async function as(user: string | null, role = 'authenticated') {
  await db.exec('reset role');
  await db.query(`select set_config('request.jwt.claim.sub', $1, false), set_config('storage.allow_delete_query', 'true', false)`, [user ?? '']);
  await db.exec(`set role ${role}`);
}
const put = (name: string, bucket = 'receipts') => db.query('insert into storage.objects (bucket_id, name) values ($1, $2)', [bucket, name]);
const names = async () => (await db.query<{ name: string }>('select name from storage.objects order by name')).rows.map((r) => r.name);
const remove = async (name: string) => (await db.query('delete from storage.objects where name = $1 returning name', [name])).rows.length;
const move = async (from: string, to: string) => (await db.query('update storage.objects set name = $2 where name = $1 returning name', [from, to])).rows.length;

beforeAll(async () => {
  db = startPglite();
  await db.exec(`create schema auth; create table auth.users (id uuid primary key);
    create function auth.uid() returns uuid language sql stable as $$ select nullif(current_setting('request.jwt.claim.sub', true), '')::uuid $$;
    create role authenticated; create role anon; grant usage on schema auth, public to authenticated, anon;`);
  await db.exec(STORAGE_SCHEMA);
  for (const f of MIGRATIONS) await db.exec(read(f));
  await db.query('insert into auth.users (id) values ($1), ($2)', [ALICE, BOB]);
  await as(ALICE);
  await db.query('select create_budget($1, $2)', [HERS, 'Alice']);
  await as(BOB);
  await db.query('select create_budget($1, $2)', [HIS, 'Bob']);
  await as(null, 'postgres');
  // What another feature of the project could have, and names that are no budget's.
  await db.exec(`insert into storage.buckets (id, name) values ('other', 'other')`);
  await put('not-a-budget/x.jpg', 'other');
  await put(`not-a-budget/${P1}.jpg`);
  await put('loose.jpg');
  await put('');
  await put(`${HERS}/${P1}.jpg`);
  await put(`${HIS}/${P2}.jpg`);
  await db.save();
}, 60_000);
beforeEach(() => db.restore(), 20_000);
afterAll(() => db.close());

const bucket = async () => {
  await as(null, 'postgres');
  return (await db.query(`select public, file_size_limit::int as max, allowed_mime_types as types from storage.buckets where id = 'receipts'`)).rows;
};

test('the bucket is private, for JPEG up to 2 MB', async () => {
  expect(await bucket()).toEqual([{ public: false, max: 2 * 1024 * 1024, types: ['image/jpeg'] }]);
});

test('the migration can run twice: it puts right what was changed by hand, and keeps pictures and rules', async () => {
  await as(null, 'postgres');
  await db.exec(`update storage.buckets set public = true, file_size_limit = null, allowed_mime_types = null where id = 'receipts'`);
  const rules = async () => (await db.query(`select policyname, cmd, roles::text, qual, with_check from pg_policies where schemaname = 'storage' order by policyname`)).rows;
  const before = await rules();
  await db.exec(read(RECEIPTS!));
  expect(await bucket()).toEqual([{ public: false, max: 2 * 1024 * 1024, types: ['image/jpeg'] }]);
  expect(await rules()).toEqual(before);
  expect(before.map((r) => [r.cmd, r.roles])).toEqual([['DELETE', '{authenticated}'], ['INSERT', '{authenticated}'], ['SELECT', '{authenticated}'], ['UPDATE', '{authenticated}']]);
  await as(ALICE);
  expect(await names()).toEqual([`${HERS}/${P1}.jpg`]);
});

test('each member sees only the pictures of their budget, and names that are no budget break nothing', async () => {
  await as(ALICE);
  expect(await names()).toEqual([`${HERS}/${P1}.jpg`]);
  await as(BOB);
  expect(await names()).toEqual([`${HIS}/${P2}.jpg`]);
});

test('a member adds and deletes pictures of their budget', async () => {
  await as(ALICE);
  await put(`${HERS}/${P2}.jpg`);
  expect(await names()).toHaveLength(2);
  expect(await remove(`${HERS}/${P2}.jpg`)).toBe(1);
});

test("nobody adds to, changes or deletes in another's budget", async () => {
  await as(BOB);
  await expect(put(`${HERS}/${P2}.jpg`)).rejects.toMatchObject({ code: '42501' });
  expect(await remove(`${HERS}/${P1}.jpg`)).toBe(0);
  expect(await move(`${HERS}/${P1}.jpg`, `${HIS}/${P1}.jpg`)).toBe(0);
  await expect(move(`${HIS}/${P2}.jpg`, `${HERS}/${P2}.jpg`)).rejects.toMatchObject({ code: '42501' });
  await as(ALICE);
  expect(await names()).toEqual([`${HERS}/${P1}.jpg`]);
});

test.each([
  ['a word for a budget', `not-a-budget/${P2}.jpg`],
  ['no folder', `${P2}.jpg`],
  ['the budget as the file', HERS],
  ['nothing', ''],
  ['an empty folder', `/${P2}.jpg`],
  ['the budget second', `x/${HERS}/${P2}.jpg`],
  ['a folder in the budget', `${HERS}/x/${P2}.jpg`],
  ['the budget in capitals', `${HERS.toUpperCase()}/${P2}.jpg`],
  ['a name that is no id', `${HERS}/holiday.jpg`],
  ['another kind of file', `${HERS}/${P2}.png`],
  ['more after the name', `${HERS}/${P2}.jpg.exe`],
  ['a line after the name', `${HERS}/${P2}.jpg\n`],
])('a path with %s is refused by the rule, not by an error', async (_, name) => {
  await as(ALICE);
  await expect(put(name)).rejects.toMatchObject({ code: '42501', message: expect.stringContaining('row-level security') });
  // By a change of name neither.
  await expect(move(`${HERS}/${P1}.jpg`, name)).rejects.toMatchObject({ code: '42501' });
});

test('the rules give nothing in another bucket', async () => {
  await as(ALICE);
  await expect(put(`${HERS}/${P2}.jpg`, 'other')).rejects.toMatchObject({ code: '42501' });
});

test.each([['anon'], ['authenticated']])('without a user, as %s: nothing at all', async (role) => {
  await as(null, role);
  expect(await names()).toEqual([]);
  await expect(put(`${HERS}/${P2}.jpg`)).rejects.toMatchObject({ code: '42501' });
  expect(await remove(`${HERS}/${P1}.jpg`)).toBe(0);
  expect(await move(`${HERS}/${P1}.jpg`, `${HERS}/${P2}.jpg`)).toBe(0);
});

test('nobody can change the bucket', async () => {
  await as(ALICE);
  expect((await db.query(`update storage.buckets set public = true returning id`)).rows).toEqual([]);
  expect(await bucket()).toMatchObject([{ public: false }]);
});
