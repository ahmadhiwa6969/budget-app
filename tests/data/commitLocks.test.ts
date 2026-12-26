/**
 * @jest-environment node
 */
// The locks of commit_changes, with several connections: PGlite has only one. It needs the programs of a Postgres server (GitHub's machines
// have them), starts one of its own in a new folder, and is skipped where there are none.
import { type ChildProcess, execFileSync, spawn } from 'child_process';
import { chownSync, existsSync, mkdtempSync, readdirSync, readFileSync, rmSync } from 'fs';
import { join } from 'path';
import { USER } from '../support/pgServer';

const HOME = '/usr/lib/postgresql';
const bin = (existsSync(HOME) ? readdirSync(HOME) : []).sort((a, b) => Number(b) - Number(a)).map((v) => join(HOME, v, 'bin')).find((d) => existsSync(join(d, 'initdb')));
jest.setTimeout(60_000);

/** Postgres doesn't run as root. */
const who = process.getuid?.() === 0 && bin ? { uid: Number(execFileSync('id', ['-u', 'postgres'])), gid: Number(execFileSync('id', ['-g', 'postgres'])) } : {};
const [BUDGET, A, B, FOOD, FUEL] = [1, 2, 3, 4, 5].map((n) => `01900000-0000-7000-8000-${String(n).padStart(12, '0')}`);
const T0 = Date.parse('2026-12-20T10:00:00.000Z');
const iso = (ms: number) => new Date(ms).toISOString();

(bin ? describe : describe.skip)('commit_changes on a server with several connections', () => {
  let dir: string;
  let server: ChildProcess;
  beforeAll(async () => {
    dir = mkdtempSync('/tmp/commit-locks-');
    if ('uid' in who) chownSync(dir, who.uid!, who.gid!);
    execFileSync(join(bin!, 'initdb'), ['-D', join(dir, 'data'), '-A', 'trust', '-U', 'postgres', '--no-sync'], { ...who, cwd: dir, stdio: 'ignore' });
    server = spawn(join(bin!, 'postgres'), ['-D', join(dir, 'data'), '-k', dir, '-c', 'listen_addresses=', '-c', 'fsync=off'], { ...who, cwd: dir, stdio: 'ignore' });
    for (let i = 0; !/1/.test(await psql('select 1;').catch(() => '')); i++) {
      if (i > 200) throw new Error('Postgres does not start');
      await new Promise((r) => setTimeout(r, 50));
    }
    await psql(`create schema auth; create table auth.users (id uuid primary key);
      create function auth.uid() returns uuid language sql stable as $$ select nullif(current_setting('request.jwt.claim.sub', true), '')::uuid $$;
      create role authenticated; create role anon; grant usage on schema auth, public to authenticated, anon;
      insert into auth.users values ('${USER}');`);
    for (const m of ['0001_init', '0002_scheduled', '0003_budget_settings', '0005_commit_changes']) await psql(readFileSync(`supabase/migrations/${m}.sql`, 'utf8'));
    await psql(`${AS_USER} select create_budget('${BUDGET}', 'Home');`);
  });
  afterAll(async () => {
    const isOver = new Promise((r) => server?.once('exit', r));
    if (server?.kill('SIGINT')) await isOver;
    if (dir) rmSync(dir, { recursive: true, force: true });
  });
  beforeEach(() =>
    psql(`truncate assignments, payees;
      insert into assignments (id, budget_id, updated_at, category_id, month, amount_iqd)
      values ('${A}', '${BUDGET}', '${iso(T0)}', '${FOOD}', '2026-12', 1000), ('${B}', '${BUDGET}', '${iso(T0)}', '${FUEL}', '2026-12', 1000);`),
  );

  const AS_USER = `set request.jwt.claim.sub = '${USER}'; set role authenticated;`;
  /** One connection. Its answers, one in a line; errors by their codes. */
  const psql = (script: string) =>
    new Promise<string>((resolve, reject) => {
      const p = spawn(join(bin!, 'psql'), ['-h', dir, '-U', 'postgres', '-qAtX', '-v', 'VERBOSITY=sqlstate'], { stdio: 'pipe' });
      let out = '';
      p.stdout.on('data', (d) => (out += d));
      p.stderr.on('data', (d) => (out += d));
      p.once('error', reject);
      p.once('close', (code) => (code ? reject(new Error(out)) : resolve(out)));
      p.stdin.end(script);
    });
  const json = (v: unknown) => `'${JSON.stringify(v)}'::jsonb`;
  const call = (expected: object, table: string, isNew: boolean, rows: object[]) => `select commit_changes('${BUDGET}', ${json(expected)}, ${json([{ table, is_new: isNew, rows }])});`;
  const amounts = async () => (await psql('select amount_iqd from assignments order by id;')).trim().split('\n').map(Number);
  /** Runs `then` while another connection has done `first`, and before it commits. */
  async function during(first: string, then: string, seconds = 0.4): Promise<string> {
    const other = psql(`${AS_USER} begin; ${first} select 'held', pg_sleep(${seconds}); commit;`);
    while (!/1/.test(await psql(`select count(*) from pg_stat_activity where wait_event = 'PgSleep';`))) await new Promise((r) => setTimeout(r, 10));
    const said = await psql(`${AS_USER} ${then}`);
    expect(await other).not.toMatch(/ERROR/);
    return said;
  }

  test('moves of 1 by several devices at once: each that is answered well counts, once, and the sum stays', async () => {
    const TIMES = 60;
    const device = (n: number) => psql(`${AS_USER}
      ${`select (extract(epoch from a.updated_at) * 1000)::bigint as ta, (extract(epoch from b.updated_at) * 1000)::bigint as tb, a.amount_iqd - 1 as na, b.amount_iqd + 1 as nb,
          to_char(greatest(a.updated_at, b.updated_at) at time zone 'UTC' + interval '${n} ms', 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"') as at
        from assignments a, assignments b where a.id = '${A}' and b.id = '${B}' \\gset
        select 'moved', commit_changes('${BUDGET}', format('{"rows":{"assignments":{"${A}":%s,"${B}":%s}}}', :'ta', :'tb')::jsonb,
          format('[{"table":"assignments","is_new":false,"rows":[{"id":"${A}","updated_at":"%s","amount_iqd":%s},{"id":"${B}","updated_at":"%s","amount_iqd":%s}]}]', :'at', :'na', :'at', :'nb')::jsonb);
      `.repeat(TIMES)}`);
    const said = (await Promise.all([1, 2, 3, 4].map(device))).join('\n');
    const moved = said.match(/^moved/gm)!.length;
    expect(await amounts()).toEqual([1000 - moved, 1000 + moved]);
    // They did meet, and for no other reason than that something had changed (or waited) was one refused.
    const codes = new Set(said.match(/ERROR: .*/g));
    expect(codes.size).toBeGreaterThan(0);
    for (const c of codes) expect(c).toMatch(/W0001|W0002|55P03/);
  });

  test('an upload of a phone that has a row, but is not stored yet, is waited for, and then the call is refused', async () => {
    const upload = `update assignments set amount_iqd = 5000, updated_at = '${iso(T0 + 30_000)}' where id = '${B}';`;
    const rows = [{ id: A, updated_at: iso(T0 + 60_000), amount_iqd: 960 }, { id: B, updated_at: iso(T0 + 60_000), amount_iqd: 1040 }];
    expect(await during(upload, call({ rows: { assignments: { [A]: T0, [B]: T0 } } }, 'assignments', false, rows))).toMatch(/W0001/);
    expect(await amounts()).toEqual([1000, 5000]);
  });

  test('two calls that each rest on a list without the row that the other adds: only the first is done', async () => {
    const add = (id: string) => call({ rows: { payees: { [id]: null } }, sets: [{ table: 'payees', where: {}, count: 0, sum: '0' }] }, 'payees', true, [{ id, updated_at: iso(T0), name: id }]);
    expect(await during(add(A), add(B))).toMatch(/W0001/);
    expect((await psql('select id from payees;')).trim()).toBe(A);
  });

  test('it does not wait long for another one, and a phone does not wait for it at all', async () => {
    const move = call({ rows: { assignments: { [A]: T0 } } }, 'assignments', false, [{ id: A, updated_at: iso(T0 + 1), amount_iqd: 1 }]);
    const from = Date.now();
    expect(await during(`select 1 from budgets for no key update;`, `insert into payees (id, budget_id, updated_at, name) values ('${A}', '${BUDGET}', now(), 'p'); select 'stored'; ${move}`, 2.5)).toMatch(/stored[^]*55P03/);
    expect(Date.now() - from).toBeGreaterThan(900);
    expect(await amounts()).toEqual([1000, 1000]);
  });
});
