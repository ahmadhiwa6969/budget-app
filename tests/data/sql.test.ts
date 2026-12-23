/**
 * @jest-environment node
 */
import { readFileSync } from 'fs';
import { join } from 'path';
import { startPglite, type TestPg } from '../support/pglite';

const MIGRATION = readFileSync(join(__dirname, '../../supabase/migrations/0001_init.sql'), 'utf8');
const MIGRATION_2 = readFileSync(join(__dirname, '../../supabase/migrations/0002_scheduled.sql'), 'utf8');
const MIGRATION_3 = readFileSync(join(__dirname, '../../supabase/migrations/0003_budget_settings.sql'), 'utf8');

// Minimal stand-in for what Supabase provides before migrations run, including its default
// privileges (ALL on new public tables/sequences/functions for anon and authenticated).
const AUTH_STUB = `
  create schema auth;
  create table auth.users (id uuid primary key);
  create function auth.uid() returns uuid language sql stable as
    $$ select nullif(current_setting('request.jwt.claim.sub', true), '')::uuid $$;
  do $$ begin
    if not exists (select 1 from pg_roles where rolname = 'authenticated') then create role authenticated; end if;
    if not exists (select 1 from pg_roles where rolname = 'anon') then create role anon; end if;
  end $$;
  grant usage on schema auth, public to authenticated, anon;
  alter default privileges in schema public grant all on tables to anon, authenticated;
  alter default privileges in schema public grant all on sequences to anon, authenticated;
  alter default privileges in schema public grant all on functions to anon, authenticated;
`;

const ALICE = '01900000-0000-7000-8000-00000000000a';
const BOB = '01900000-0000-7000-8000-00000000000b';
const B_ALICE = '01900000-0000-7000-8000-0000000000a1';
const B_BOB = '01900000-0000-7000-8000-0000000000b1';
const ACC = '01900000-0000-7000-8000-0000000000c1';

let db: TestPg;

async function as(user: string | null, role = 'authenticated') {
  await db.exec('reset role');
  await db.query(`select set_config('request.jwt.claim.sub', $1, false)`, [user ?? '']);
  await db.exec(`set role ${role}`);
}

async function insertAccount(updatedAt: string, name: string, id = ACC, budget = B_ALICE) {
  await db.query(
    `insert into accounts (id, budget_id, updated_at, name, type, currency)
     values ($1, $2, $3, $4, 'cash', 'IQD')
     on conflict (id) do update set updated_at = excluded.updated_at, name = excluded.name`,
    [id, budget, updatedAt, name],
  );
}

async function account(id = ACC) {
  const r = await db.query<{ name: string; updated_at: Date; server_updated_at: Date }>(
    'select name, updated_at, server_updated_at from accounts where id = $1',
    [id],
  );
  return r.rows[0];
}

// Starting Postgres and migrating takes seconds, so it is done once and every test gets its own copy.
beforeAll(async () => {
  db = startPglite();
  await db.exec(AUTH_STUB);
  await db.exec(MIGRATION);
  await db.exec(MIGRATION_2);
  await db.exec(MIGRATION_3);
  await db.query('insert into auth.users (id) values ($1), ($2)', [ALICE, BOB]);
  await as(ALICE);
  await db.query('select create_budget($1, $2)', [B_ALICE, 'Alice']);
  await as(BOB);
  await db.query('select create_budget($1, $2)', [B_BOB, 'Bob']);
  await db.exec('reset role');
  await db.save();
}, 60_000);

beforeEach(async () => {
  await db.restore();
  await as(BOB); // the session the set-up ends in; a copy starts as superuser
}, 20_000);

afterAll(async () => {
  await db.close();
});

describe('supabase migration', () => {
  test("rls hides other users' budgets", async () => {
    await as(ALICE);
    const budgets = await db.query<{ id: string }>('select id from budgets');
    expect(budgets.rows.map((r) => r.id)).toEqual([B_ALICE]);
    const members = await db.query<{ user_id: string }>('select user_id from budget_members');
    expect(members.rows.map((r) => r.user_id)).toEqual([ALICE]);

    await insertAccount('2026-12-09T10:00:00.000Z', 'Cash');
    await as(BOB);
    expect((await db.query('select * from accounts')).rows).toEqual([]);
    // Bob cannot write into Alice's budget.
    await expect(insertAccount('2026-12-09T10:00:00.000Z', 'Hijack', 
      '01900000-0000-7000-8000-0000000000c2')).rejects.toThrow(/row-level security/);
    // ...nor update Alice's rows (they are invisible, so 0 rows change).
    await db.query(`update accounts set name = 'x', updated_at = now() + interval '1 day'`);
    await as(ALICE);
    expect((await account()).name).toBe('Cash');
  });

  test('budget_members cannot be inserted by clients', async () => {
    await as(BOB);
    await expect(
      db.query('insert into budget_members (budget_id, user_id) values ($1, $2)', [B_ALICE, BOB]),
    ).rejects.toThrow(/permission denied/);
  });

  test('a member cannot move a row into a budget they do not belong to', async () => {
    await as(ALICE);
    await insertAccount('2026-12-09T10:00:00.000Z', 'Cash');
    await expect(
      db.query(
        `update accounts set budget_id = $1, updated_at = '2026-12-09T11:00:00.000Z' where id = $2`,
        [B_BOB, ACC],
      ),
    ).rejects.toThrow(/row-level security/);
    const r = await db.query<{ budget_id: string; name: string }>(
      'select budget_id, name from accounts where id = $1',
      [ACC],
    );
    expect(r.rows).toEqual([{ budget_id: B_ALICE, name: 'Cash' }]);
  });

  test('a cross-tenant upsert on a colliding id fails and leaves the row unchanged', async () => {
    await as(ALICE);
    await insertAccount('2026-12-09T10:00:00.000Z', 'Cash');
    await as(BOB);
    await expect(insertAccount('2026-12-09T12:00:00.000Z', 'Stolen', ACC, B_BOB)).rejects.toThrow(
      /row-level security/,
    );
    await as(ALICE);
    const after = await account();
    expect(after.name).toBe('Cash');
    expect(after.updated_at.toISOString()).toBe('2026-12-09T10:00:00.000Z');
  });

  test('client roles get only the explicit grants despite Supabase defaults', async () => {
    const priv = async (role: string, table: string, p: string) =>
      (
        await db.query<{ ok: boolean }>('select has_table_privilege($1, $2, $3) as ok', [
          role,
          table,
          p,
        ])
      ).rows[0].ok;
    for (const table of ['public.accounts', 'public.scheduled_transactions', 'public.budget_settings']) {
      for (const p of ['SELECT', 'INSERT', 'UPDATE']) expect(await priv('authenticated', table, p)).toBe(true);
      for (const p of ['DELETE', 'TRUNCATE']) expect(await priv('authenticated', table, p)).toBe(false);
    }
    for (const p of ['SELECT', 'INSERT', 'UPDATE', 'DELETE', 'TRUNCATE']) {
      expect(await priv('anon', 'public.accounts', p)).toBe(false);
      expect(await priv('anon', 'public.scheduled_transactions', p)).toBe(false);
      expect(await priv('anon', 'public.budget_settings', p)).toBe(false);
      expect(await priv('anon', 'public.budget_members', p)).toBe(false);
    }
    expect(await priv('authenticated', 'public.budget_members', 'SELECT')).toBe(true);
    for (const p of ['INSERT', 'UPDATE', 'DELETE']) expect(await priv('authenticated', 'public.budget_members', p)).toBe(false);
    const fn = async (role: string) =>
      (
        await db.query<{ ok: boolean }>(
          `select has_function_privilege($1, 'public.create_budget(uuid, text)', 'execute') as ok`,
          [role],
        )
      ).rows[0].ok;
    expect(await fn('authenticated')).toBe(true);
    expect(await fn('anon')).toBe(false);
  });

  test('lww_guard keeps newer row', async () => {
    await as(ALICE);
    await insertAccount('2026-12-09T10:00:00.000Z', 'Newer');
    const before = await account();
    await insertAccount('2026-12-09T09:00:00.000Z', 'Older');
    const after = await account();
    expect(after.name).toBe('Newer');
    expect(after.updated_at.toISOString()).toBe('2026-12-09T10:00:00.000Z');
    expect(after.server_updated_at.getTime()).toBe(before.server_updated_at.getTime());
  });

  test('lww_guard accepts an equal timestamp', async () => {
    await as(ALICE);
    await insertAccount('2026-12-09T10:00:00.000Z', 'First');
    await insertAccount('2026-12-09T10:00:00.000Z', 'Second');
    expect((await account()).name).toBe('Second');
  });

  test('server_updated_at advances on update', async () => {
    await as(ALICE);
    await insertAccount('2026-12-09T10:00:00.000Z', 'A');
    const before = await account();
    await new Promise((r) => setTimeout(r, 5));
    // A client-supplied server_updated_at is ignored.
    await db.query(
      `update accounts set name = 'B', updated_at = '2026-12-09T11:00:00.000Z',
         server_updated_at = '2000-01-01' where id = $1`,
      [ACC],
    );
    const after = await account();
    expect(after.name).toBe('B');
    expect(after.server_updated_at.getTime()).toBeGreaterThan(before.server_updated_at.getTime());
  });

  test('assignments allow one live row per (category, month)', async () => {
    await as(ALICE);
    const cat = '01900000-0000-7000-8000-0000000000d1';
    const ins = (id: string, deleted: boolean) =>
      db.query(
        `insert into assignments (id, budget_id, updated_at, deleted, category_id, month, amount_iqd)
         values ($1, $2, now(), $3, $4, '2026-12', 5)`,
        [id, B_ALICE, deleted, cat],
      );
    await ins('01900000-0000-7000-8000-0000000000e1', true);
    await ins('01900000-0000-7000-8000-0000000000e2', false);
    await expect(ins('01900000-0000-7000-8000-0000000000e3', false)).rejects.toThrow(/unique/);
  });

  test('every table has RLS enabled and no delete policy', async () => {
    const rls = await db.query<{ relname: string; relrowsecurity: boolean }>(
      `select relname, relrowsecurity from pg_class
       where relnamespace = 'public'::regnamespace and relkind = 'r' order by relname`,
    );
    expect(rls.rows).toHaveLength(13);
    expect(rls.rows.map((r) => r.relname)).toContain('scheduled_transactions');
    expect(rls.rows.map((r) => r.relname)).toContain('budget_settings');
    expect(rls.rows.every((r) => r.relrowsecurity)).toBe(true);
    const del = await db.query(
      `select * from pg_policies where schemaname = 'public' and cmd in ('DELETE', 'ALL')`,
    );
    expect(del.rows).toEqual([]);

    await as(ALICE);
    await insertAccount('2026-12-09T10:00:00.000Z', 'Cash');
    await expect(db.query('delete from accounts')).rejects.toThrow(/permission denied/);
    await as(ALICE);
    expect((await account()).name).toBe('Cash');
  });

  test('RLS policies evaluate auth.uid() once per statement: (select auth.uid())', async () => {
    const res = await db.query<{ policyname: string; qual: string | null; with_check: string | null }>(
      `select policyname, qual, with_check from pg_policies where schemaname = 'public'`,
    );
    expect(res.rows.length).toBeGreaterThan(0);
    for (const p of res.rows)
      for (const expr of [p.qual, p.with_check]) {
        if (!expr) continue;
        expect(expr).toMatch(/auth\.uid\(\)/);
        // Every call sits inside a scalar sub-select (an initPlan), never bare per row.
        expect(expr.replace(/\(\s*SELECT auth\.uid\(\) AS uid\)/gi, '')).not.toMatch(/auth\.uid\(\)/);
      }
  });

  const SCHED = '01900000-0000-7000-8000-0000000000f1';
  async function insertSchedule(updatedAt: string, name: string, budget = B_ALICE) {
    await db.query(
      `insert into scheduled_transactions (id, budget_id, updated_at, account_id, name, amount, rule, anchor_day, start_date)
       values ($1, $2, $3, $4, $5, -1000, '{"freq":"month","every":1}', 1, '2026-12-01')
       on conflict (id) do update set updated_at = excluded.updated_at, name = excluded.name`,
      [SCHED, budget, updatedAt, ACC, name],
    );
  }
  const scheduleName = async () =>
    (await db.query<{ name: string }>('select name from scheduled_transactions where id = $1', [SCHED])).rows[0]?.name;

  test("rls hides other users' scheduled_transactions", async () => {
    await db.exec('reset role');
    await insertSchedule('2026-12-09T10:00:00.000Z', 'Rent');
    const count = async () =>
      Number((await db.query<{ n: string }>('select count(*) as n from scheduled_transactions')).rows[0].n);
    await as(BOB);
    expect(await count()).toBe(0);
    await as(ALICE);
    expect(await count()).toBe(1);
  });

  test('scheduled_transactions has select/insert/update policies, RLS on, lww_guard, pull index', async () => {
    const p = await db.query<{ policyname: string }>(
      `select policyname from pg_policies where tablename = 'scheduled_transactions' order by 1`,
    );
    expect(p.rows.map((r) => r.policyname)).toEqual([
      'scheduled_transactions_insert',
      'scheduled_transactions_select',
      'scheduled_transactions_update',
    ]);
    const rls = await db.query<{ relrowsecurity: boolean }>(
      `select relrowsecurity from pg_class where oid = 'public.scheduled_transactions'::regclass`,
    );
    expect(rls.rows[0].relrowsecurity).toBe(true);
    const idx = await db.query(
      `select 1 from pg_indexes where tablename = 'scheduled_transactions' and indexname = 'scheduled_transactions_pull_idx'`,
    );
    expect(idx.rows).toHaveLength(1);

    await as(ALICE);
    await insertSchedule('2026-12-09T10:00:00.000Z', 'Newer');
    await insertSchedule('2026-12-09T09:00:00.000Z', 'Older');
    expect(await scheduleName()).toBe('Newer');
  });

  test('scheduled_transactions rejects an invalid rule', async () => {
    await as(ALICE);
    await expect(
      db.query(
        `insert into scheduled_transactions (id, budget_id, updated_at, account_id, amount, rule, anchor_day, start_date)
         values ($1, $2, now(), $3, -1, '{"freq":"month","every":0}', 1, '2026-12-01')`,
        [SCHED, B_ALICE, ACC],
      ),
    ).rejects.toThrow(/check constraint/);
  });

  test('transactions.schedule_id exists and is nullable', async () => {
    const c = await db.query<{ data_type: string; is_nullable: string }>(
      `select data_type, is_nullable from information_schema.columns
       where table_schema = 'public' and table_name = 'transactions' and column_name = 'schedule_id'`,
    );
    expect(c.rows).toEqual([{ data_type: 'uuid', is_nullable: 'YES' }]);
  });

  test('0002 can be applied twice', async () => {
    await db.exec('reset role');
    await db.exec(MIGRATION_2);
    const p = await db.query(`select policyname from pg_policies where tablename = 'scheduled_transactions'`);
    expect(p.rows).toHaveLength(3);
  });

  const SETTING = '01900000-0000-7000-8000-0000000000f2';
  async function upsertSetting(updatedAt: string, value: string, budget = B_ALICE) {
    await db.query(
      `insert into budget_settings (id, budget_id, updated_at, key, value)
       values ($1, $2, $3, 'bill-dismissed:k', $4)
       on conflict (id) do update set updated_at = excluded.updated_at, value = excluded.value`,
      [SETTING, budget, updatedAt, value],
    );
  }
  const settingValue = async () =>
    (await db.query<{ value: string }>('select value from budget_settings where id = $1', [SETTING])).rows[0]?.value;

  test("rls hides other users' budget_settings", async () => {
    await db.exec('reset role');
    await upsertSetting('2026-12-09T10:00:00.000Z', '1');
    const count = async () =>
      Number((await db.query<{ n: string }>('select count(*) as n from budget_settings')).rows[0].n);
    await as(BOB);
    expect(await count()).toBe(0);
    await as(ALICE);
    expect(await count()).toBe(1);
  });

  test('budget_settings has select/insert/update policies, RLS on, lww_guard, pull index', async () => {
    const p = await db.query<{ policyname: string }>(
      `select policyname from pg_policies where tablename = 'budget_settings' order by 1`,
    );
    expect(p.rows.map((r) => r.policyname)).toEqual([
      'budget_settings_insert',
      'budget_settings_select',
      'budget_settings_update',
    ]);
    const rls = await db.query<{ relrowsecurity: boolean }>(
      `select relrowsecurity from pg_class where oid = 'public.budget_settings'::regclass`,
    );
    expect(rls.rows[0].relrowsecurity).toBe(true);
    const idx = await db.query(
      `select 1 from pg_indexes where tablename = 'budget_settings' and indexname = 'budget_settings_pull_idx'`,
    );
    expect(idx.rows).toHaveLength(1);

    await as(ALICE);
    await upsertSetting('2026-12-09T10:00:00.000Z', 'newer');
    await upsertSetting('2026-12-09T09:00:00.000Z', 'older');
    expect(await settingValue()).toBe('newer');
  });

  test('0003 can be applied twice', async () => {
    await db.exec('reset role');
    await db.exec(MIGRATION_3);
    const p = await db.query(`select policyname from pg_policies where tablename = 'budget_settings'`);
    expect(p.rows).toHaveLength(3);
  });

  test('create_budget refuses anonymous callers', async () => {
    await as(null);
    await expect(db.query('select create_budget($1, $2)', [ACC, 'x'])).rejects.toThrow(
      /not authenticated/,
    );
    await as(null, 'anon');
    await expect(db.query('select create_budget($1, $2)', [ACC, 'x'])).rejects.toThrow(
      /permission denied/,
    );
  });

  test("create_budget cannot claim someone else's budget", async () => {
    await as(BOB);
    await expect(db.query('select create_budget($1, $2)', [B_ALICE, 'mine'])).rejects.toThrow(
      /already exists/,
    );
    await as(ALICE);
    await db.query('select create_budget($1, $2)', [B_ALICE, 'again']); // idempotent for owner
    const r = await db.query<{ name: string }>('select name from budgets');
    expect(r.rows).toEqual([{ name: 'Alice' }]);
  });
});
