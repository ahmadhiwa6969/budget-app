import Database from 'better-sqlite3';
import type { SupabaseClient } from '@supabase/supabase-js';
import { drizzle } from 'drizzle-orm/better-sqlite3';
import { migrate } from 'drizzle-orm/better-sqlite3/migrator';
import type { TableName } from '../../src/data/repository';
import { createSqliteRepository, getSetting, readOutbox } from '../../src/data/sqliteRepository';
import { mergeRow } from '../../src/data/sync/merge';
import {
  createSyncEngine,
  supabaseRemote,
  type RemoteStore,
  SYNC_ORDER,
  type SyncStatus,
} from '../../src/data/sync/syncEngine';
import { backfillLooksAfterFirstSync } from '../../src/data/sync/lookBackfill';
import { createServices } from '../../src/data/services';
import type { Account, Assignment, Budget, BudgetSetting, Category, Payee, ScheduledTransaction, Transaction } from '../../src/domain/types';
import { budgetSettingId, dismissedBillKeys } from '../../src/domain/budgetSettings';

const BUDGET = '01900000-0000-7000-8000-0000000000b1';
const ALL: TableName[] = [
  'rates', // deliberately out of order: the engine sorts by dependency
  'budgets',
  'accounts',
  'category_groups',
  'categories',
  'payees',
  'transactions',
  'subtransactions',
  'assignments',
  'transfer_shortcuts',
  'budget_settings',
];
const acct = { name: 'Cash', type: 'cash', currency: 'IQD', closed: false, sort: 0, icon: null } as const;
type Row = Record<string, any>;

const iso = (ms: number) => new Date(ms).toISOString();

/**
 * In-memory stand-in for Supabase: server clock stamping (one stamp per push statement),
 * lww_guard (older updatedAt rejected, existing row returned), the assignments partial unique
 * index (atomic 23505 for the whole statement), 5 s pull overlap with keyset continuation.
 */
class FakeRemote implements RemoteStore {
  data = new Map<string, Map<string, { row: Row; sua: number }>>();
  now = Date.parse('2026-12-09T10:00:00.000Z');
  pageSize = 500;
  offline = false;
  /** Store the rows, then throw (the response is lost). */
  failAfterStore = 0;
  /** Go offline after this many more successful pulls. */
  offlineAfterPulls = Infinity;
  /** Always reject assignment pushes with 23505. */
  forceUnique = false;
  budgetsCreated: string[] = [];
  pushes: { table: string; rows: Row[] }[] = [];
  pulls: { table: string; cursor: string | null }[] = [];

  private t(table: string) {
    let m = this.data.get(table);
    if (!m) this.data.set(table, (m = new Map()));
    return m;
  }
  private net() {
    if (this.offline) throw new TypeError('Network request failed');
  }
  rows(table: string): Row[] {
    return [...this.t(table).values()].map((r) => r.row);
  }
  get(table: string, id: string): Row | undefined {
    return this.t(table).get(id)?.row;
  }
  /** Write directly on the server (another client), bypassing lww; sua defaults to a fresh stamp. */
  seed(table: string, row: Row, sua = ++this.now) {
    this.t(table).set(row.id, { row: { ...row }, sua });
  }

  async ensureBudget(name: string) {
    this.net();
    this.budgetsCreated.push(name);
  }

  async push(table: string, rows: Row[]) {
    this.net();
    this.pushes.push({ table, rows: rows.map((r) => ({ ...r })) });
    const store = this.t(table);
    if (table === 'assignments') {
      const after = new Map([...store].map(([k, v]) => [k, v.row]));
      for (const r of rows) {
        const ex = after.get(r.id);
        if (!ex || r.updatedAt >= ex.updatedAt) after.set(r.id, r);
      }
      const seen = new Set<string>();
      for (const r of after.values()) {
        if (r.deleted) continue;
        const k = `${r.budgetId}|${r.categoryId}|${r.month}`;
        if (seen.has(k) || this.forceUnique)
          throw Object.assign(new Error('duplicate key value violates unique constraint'), {
            code: '23505',
          });
        seen.add(k);
      }
    }
    const sua = ++this.now;
    const rejectedNewer: Row[] = [];
    for (const r of rows) {
      const ex = store.get(r.id);
      if (ex && r.updatedAt < ex.row.updatedAt) {
        rejectedNewer.push({ ...ex.row });
        continue;
      }
      if (ex && JSON.stringify(ex.row) === JSON.stringify(r)) continue; // no phantom bump
      store.set(r.id, { row: { ...r }, sua });
    }
    if (this.failAfterStore > 0) {
      this.failAfterStore--;
      throw new Error('response lost');
    }
    return { rejectedNewer };
  }

  async pullSince(table: string, cursor: string | null) {
    this.net();
    if (this.offlineAfterPulls <= 0) {
      this.offline = true;
      this.net();
    }
    this.offlineAfterPulls--;
    this.pulls.push({ table, cursor });
    const all = [...this.t(table).entries()]
      .map(([id, v]) => ({ id, ...v }))
      .sort((a, b) => a.sua - b.sua || (a.id < b.id ? -1 : 1));
    let from = all;
    const [ts, kid] = (cursor ?? '').split('|');
    if (kid) {
      const t = Date.parse(ts);
      from = all.filter((r) => r.sua > t || (r.sua === t && r.id > kid));
    } else if (ts) {
      from = all.filter((r) => r.sua > Date.parse(ts) - 5000);
    }
    const page = from.slice(0, this.pageSize);
    if (!page.length) return { rows: [], cursor: ts || null, more: false };
    const last = page[page.length - 1];
    const more = page.length === this.pageSize;
    const maxTs = !kid && ts && Date.parse(ts) > last.sua ? ts : iso(last.sua);
    return {
      rows: page.map((r) => ({ ...r.row })),
      cursor: more ? `${iso(last.sua)}|${last.id}` : maxTs,
      more,
    };
  }
}

function device(remote: RemoteStore, tables: TableName[] = ALL, extra: Row = {}) {
  const db = drizzle(new Database(':memory:'));
  migrate(db, { migrationsFolder: './drizzle' });
  const repo = createSqliteRepository(db, BUDGET);
  const engine = createSyncEngine({ db, repo, remote, budgetId: BUDGET, tables, ...extra });
  const raw = (table: string, id: string) =>
    db.$client.prepare(`select * from ${table} where id = ?`).get(id) as Row | undefined;
  return { db, repo, engine, raw };
}

describe('mergeRow', () => {
  test('newer updatedAt wins; ties go to remote; missing local takes remote', () => {
    const a = { updatedAt: '2026-12-09T10:00:00.000Z' };
    const b = { updatedAt: '2026-12-09T10:00:00.001Z' };
    expect(mergeRow(null, a)).toBe('take_remote');
    expect(mergeRow(a, b)).toBe('take_remote');
    expect(mergeRow(b, a)).toBe('keep_local');
    expect(mergeRow(a, { ...a })).toBe('take_remote');
  });
});

describe('syncEngine', () => {
  test('offline writes queue and push on next sync', async () => {
    const remote = new FakeRemote();
    const { db, repo, engine } = device(remote);
    await repo.upsert<Budget>('budgets', { name: 'Home', baseCurrency: 'IQD' });
    const a = await repo.upsert<Account>('accounts', { ...acct });
    remote.offline = true;
    const r1 = await engine.syncNow();
    expect(r1.status).toBe('offline');
    expect(engine.lastError).toBeInstanceOf(TypeError);
    expect(await readOutbox(db, 10)).toHaveLength(2);
    expect(remote.rows('accounts')).toEqual([]);

    remote.offline = false;
    const r2 = await engine.syncNow();
    expect(r2.status).toBe('idle');
    expect(engine.lastSyncedAt).toEqual(expect.any(String));
    expect(remote.budgetsCreated).toEqual(['Home']);
    expect(remote.get('accounts', a.id)).toEqual(a);
    expect(await readOutbox(db, 10)).toEqual([]);
    // Budget creation happens once.
    await repo.upsert<Account>('accounts', { ...acct, name: 'B' });
    await engine.syncNow();
    expect(remote.budgetsCreated).toEqual(['Home']);
    expect(await getSetting(db, 'sync.budgetCreated')).toBe('1');
  });

  test('pushes parents before children (dependency order) and deletions before live rows', async () => {
    const remote = new FakeRemote();
    const { repo, engine } = device(remote);
    await repo.upsert<Payee>('payees', { name: 'Shop', defaultCategoryId: null });
    const a = await repo.upsert<Account>('accounts', { ...acct });
    await repo.upsert<Budget>('budgets', { name: 'Home', baseCurrency: 'IQD' });
    await engine.syncNow();
    expect(remote.pushes.map((p) => p.table)).toEqual(['budgets', 'accounts', 'payees']);
    await repo.upsert<Account>('accounts', { ...acct, name: 'New' });
    await repo.softDelete('accounts', a.id); // queued after the new row, pushed before it
    remote.pushes = [];
    await engine.syncNow();
    expect(remote.pushes.map((p) => p.rows.map((r) => r.deleted))).toEqual([[true], [false]]);
  });

  test('schedules go after the transactions, so no device sees one count a payment that is not there yet', () => {
    expect(SYNC_ORDER.indexOf('scheduled_transactions')).toBeGreaterThan(SYNC_ORDER.indexOf('transactions'));
  });

  test('SYNC_ORDER ends with budget_settings', () => {
    expect(SYNC_ORDER[SYNC_ORDER.length - 1]).toBe('budget_settings');
    expect(SYNC_ORDER.slice(-2)).toEqual(['rates', 'budget_settings']);
  });

  test('a budget_settings row pushes from one device and pulls into another', async () => {
    const remote = new FakeRemote();
    const a = device(remote);
    const b = device(remote);
    const row = await a.repo.upsert<BudgetSetting>('budget_settings', {
      id: budgetSettingId(BUDGET, 'bill-dismissed:k'),
      key: 'bill-dismissed:k',
      value: '1',
    });
    await a.engine.syncNow();
    expect(remote.get('budget_settings', row.id)).toEqual(row);
    await b.engine.syncNow();
    expect(await b.repo.get<BudgetSetting>('budget_settings', row.id)).toEqual(row);
  });

  test('bills dismissed offline on two devices: the same one converges on one row, different ones both survive', async () => {
    const remote = new FakeRemote();
    const a = device(remote);
    const b = device(remote);
    const onA = createServices(a.repo, () => 1000);
    const onB = createServices(b.repo, () => 1000);
    await onA.seedBudget('Home', []);
    await a.engine.syncNow();
    await b.engine.syncNow();

    remote.offline = true;
    await onA.dismissBill('month|IQD|p:both');
    await onA.dismissBill('month|IQD|p:only-a');
    await onB.dismissBill('month|IQD|p:both');
    await onB.dismissBill('week|IQD|p:only-b');
    expect((await a.engine.syncNow()).status).toBe('offline');
    expect((await b.engine.syncNow()).status).toBe('offline');

    remote.offline = false;
    for (const d of [a, b, a]) expect((await d.engine.syncNow()).status).toBe('idle');

    const expected = ['month|IQD|p:both', 'month|IQD|p:only-a', 'week|IQD|p:only-b'];
    const byId = (rows: Row[]) => [...rows].sort((x, y) => (x.id < y.id ? -1 : 1));
    const rowsA = await a.repo.list<BudgetSetting>('budget_settings');
    const rowsB = await b.repo.list<BudgetSetting>('budget_settings');
    expect(rowsA.map((r) => r.key).sort()).toEqual(expected.map((k) => `bill-dismissed:${k}`));
    expect(byId(rowsB)).toEqual(byId(rowsA));
    expect(byId(remote.rows('budget_settings'))).toEqual(byId(rowsA));
    expect([...dismissedBillKeys(rowsA)].sort()).toEqual(expected);
  });

  test('the same bill scheduled offline on two devices gives one schedule and one payment a month', async () => {
    const remote = new FakeRemote();
    const tables: TableName[] = [...ALL, 'scheduled_transactions'];
    const a = device(remote, tables);
    const b = device(remote, tables);
    const onA = createServices(a.repo, () => 1000);
    const onB = createServices(b.repo, () => 1000);
    await onA.seedBudget('Home', []);
    const cash = await onA.createAccount({ name: 'Cash', type: 'cash', currency: 'IQD', startingBalance: 0 });
    const bill = await onA.addTransaction({ accountId: cash.id, date: '2026-12-05', amount: -35_000, payeeName: 'Earthlink' });
    const sync = async () => {
      for (const d of [a, b, a]) expect((await d.engine.syncNow()).status).toBe('idle');
    };
    await sync();

    const input = {
      accountId: cash.id,
      payeeName: 'Earthlink',
      amount: -35_000,
      rule: { freq: 'month' as const, every: 1 },
      startDate: '2026-12-05',
      remind: true,
      firstTransactionId: bill.id,
    };
    remote.offline = true;
    await onA.createSchedule(input, '2026-12-21');
    await onB.createSchedule(input, '2026-12-21');
    remote.offline = false;
    await sync();
    await onA.autoEnterDue('2027-01-05');
    await onB.autoEnterDue('2027-01-05');
    await sync();

    for (const d of [a, b]) {
      const schedules = await d.repo.list<ScheduledTransaction>('scheduled_transactions');
      expect(schedules).toEqual([expect.objectContaining({ enteredCount: 2, nextDate: '2027-02-05' })]);
      const payments = await d.repo.list<Transaction>('transactions', { amount: -35_000 });
      expect(payments.map((t) => [t.date, t.scheduleId]).sort()).toEqual([
        ['2026-12-05', schedules[0].id],
        ['2027-01-05', schedules[0].id],
      ]);
    }
  });

  test('retry push is idempotent', async () => {
    const remote = new FakeRemote();
    const { db, repo, engine } = device(remote);
    const a = await repo.upsert<Account>('accounts', { ...acct });
    const p = await repo.upsert<Payee>('payees', { name: 'Shop', defaultCategoryId: null });
    remote.failAfterStore = 1;
    const r1 = await engine.syncNow();
    expect(r1.status).toBe('error');
    expect(remote.rows('accounts')).toEqual([a]); // stored although the push "failed"
    // Only the failed table stays queued; later tables went through in the same run.
    expect(await readOutbox(db, 10)).toEqual([expect.objectContaining({ table: 'accounts' })]);

    const r2 = await engine.syncNow();
    expect(r2.status).toBe('idle');
    expect(remote.rows('accounts')).toEqual([a]);
    expect(remote.rows('payees')).toEqual([p]);
    expect(await readOutbox(db, 10)).toEqual([]);
    expect(await repo.list('accounts')).toEqual([a]);
    expect(db.$client.prepare('select count(*) n from accounts').get()).toEqual({ n: 1 });
  });

  test('newer remote wins, older remote ignored', async () => {
    const remote = new FakeRemote();
    const { repo, engine } = device(remote);
    const a = await repo.upsert<Account>('accounts', { ...acct, name: 'A' });
    const b = await repo.upsert<Account>('accounts', { ...acct, name: 'B' });
    await engine.syncNow();
    // Another client wrote a newer A; a stale (older) B landed on the server too.
    remote.seed('accounts', { ...a, name: 'A remote', updatedAt: iso(Date.now() + 60_000) });
    remote.seed('accounts', { ...b, name: 'B stale', updatedAt: '2020-01-01T00:00:00.000Z' });
    await engine.syncNow();
    expect((await repo.get<Account>('accounts', a.id))!.name).toBe('A remote');
    expect(await repo.get<Account>('accounts', b.id)).toEqual(b);
  });

  test('a newer local edit is pushed and survives a pull of the older server row', async () => {
    const remote = new FakeRemote();
    const { db, repo, engine } = device(remote);
    const a = await repo.upsert<Account>('accounts', { ...acct, name: 'A' });
    await engine.syncNow();
    const edited = await repo.upsert<Account>('accounts', { ...a, name: 'A2' });
    await engine.syncNow();
    expect(remote.get('accounts', a.id)).toEqual(edited);
    expect(await repo.get<Account>('accounts', a.id)).toEqual(edited);
    expect(await readOutbox(db, 10)).toEqual([]);
  });

  test('soft delete propagates both ways', async () => {
    const remote = new FakeRemote();
    const A = device(remote);
    const B = device(remote);
    const acc = await A.repo.upsert<Account>('accounts', { ...acct });
    const pay = await B.repo.upsert<Payee>('payees', { name: 'Shop', defaultCategoryId: null });
    await A.engine.syncNow();
    await B.engine.syncNow();
    await A.engine.syncNow();
    expect(await B.repo.get('accounts', acc.id)).toEqual(acc);
    expect(await A.repo.get('payees', pay.id)).toEqual(pay);

    await B.repo.softDelete('accounts', acc.id); // B -> A
    await A.repo.softDelete('payees', pay.id); // A -> B
    await B.engine.syncNow();
    await A.engine.syncNow();
    await B.engine.syncNow();
    expect(remote.get('accounts', acc.id)!.deleted).toBe(true);
    expect(remote.get('payees', pay.id)!.deleted).toBe(true);
    expect(await A.repo.list('accounts')).toEqual([]);
    expect(await B.repo.list('payees')).toEqual([]);
    expect(A.raw('accounts', acc.id)!.deleted).toBe(1);
    expect(B.raw('payees', pay.id)!.deleted).toBe(1);
  });

  test('pull cursor advances and is persisted', async () => {
    const remote = new FakeRemote();
    remote.pageSize = 2;
    const { db, repo, engine } = device(remote, ['accounts']);
    for (let i = 0; i < 5; i++)
      remote.seed('accounts', { ...acct, id: `a${i}`, budgetId: BUDGET, updatedAt: iso(1e12 + i), deleted: false });
    const lastSua = remote.now;
    // Offline after two pages: the cursor of the second page must already be persisted.
    remote.offlineAfterPulls = 2;
    expect((await engine.syncNow()).status).toBe('offline');
    expect(await getSetting(db, 'sync.cursor.accounts')).toBe(`${iso(lastSua - 1)}|a3`);
    expect(await repo.list('accounts')).toHaveLength(4);

    remote.offline = false;
    remote.offlineAfterPulls = Infinity;
    remote.pulls = [];
    expect((await engine.syncNow()).status).toBe('idle');
    expect(remote.pulls[0].cursor).toBe(`${iso(lastSua - 1)}|a3`);
    expect(await repo.list('accounts')).toHaveLength(5);
    expect(await getSetting(db, 'sync.cursor.accounts')).toBe(iso(lastSua));

    remote.seed('accounts', { ...acct, id: 'a9', budgetId: BUDGET, updatedAt: iso(1e12 + 9), deleted: false });
    remote.pulls = [];
    await engine.syncNow();
    expect(remote.pulls[0].cursor).toBe(iso(lastSua));
    expect(await getSetting(db, 'sync.cursor.accounts')).toBe(iso(remote.now));
    expect(await repo.list('accounts')).toHaveLength(6);
  });

  test('a burst larger than a page within the overlap window still makes progress', async () => {
    const remote = new FakeRemote();
    remote.pageSize = 3;
    const { repo, engine } = device(remote, ['accounts']);
    for (let i = 0; i < 10; i++)
      remote.seed('accounts', { ...acct, id: `a${i}`, budgetId: BUDGET, updatedAt: iso(1e12), deleted: false }, remote.now);
    await engine.syncNow();
    expect(await repo.list('accounts')).toHaveLength(10);
    await engine.syncNow(); // overlap re-reads all 10 in pages, then stops
    expect(await repo.list('accounts')).toHaveLength(10);
  });

  test('cursor overlap does not re-apply older data', async () => {
    const remote = new FakeRemote();
    const { repo, engine } = device(remote, ['accounts']);
    const a = await repo.upsert<Account>('accounts', { ...acct, name: 'A' });
    await engine.syncNow();
    const changes: string[] = [];
    repo.onChange((t) => changes.push(t));
    // Overlap re-delivers A unchanged: nothing is written.
    await engine.syncNow();
    expect(changes).toEqual([]);
    // A late-committing server transaction stamped inside the overlap window: an older version
    // of A (ignored) and a genuinely new row (applied).
    const sua = remote.now - 1000;
    remote.seed('accounts', { ...a, name: 'A old', updatedAt: '2020-01-01T00:00:00.000Z' }, sua);
    remote.seed('accounts', { ...acct, id: 'late', budgetId: BUDGET, updatedAt: iso(1e12), deleted: false }, sua);
    await engine.syncNow();
    expect(await repo.get<Account>('accounts', a.id)).toEqual(a);
    expect((await repo.get<Account>('accounts', 'late'))!.id).toBe('late');
  });

  test('rejectedNewer rows from push are applied locally', async () => {
    const remote = new FakeRemote();
    // Pull nothing but budgets, so only the push path can bring the newer row in.
    const { db, repo, engine } = device(remote, ['budgets']);
    const a = await repo.upsert<Account>('accounts', { ...acct, name: 'A' });
    await engine.syncNow();
    await repo.upsert<Account>('accounts', { ...a, name: 'mine' });
    const newer = { ...a, name: 'theirs', updatedAt: iso(Date.now() + 60_000) };
    remote.seed('accounts', newer);
    expect((await engine.syncNow()).status).toBe('idle');
    expect(await repo.get<Account>('accounts', a.id)).toEqual(newer);
    expect(remote.get('accounts', a.id)).toEqual(newer);
    expect(await readOutbox(db, 10)).toEqual([]);
  });

  test.each([
    ['later local write wins', 'A', 'B', 7],
    ['earlier local write loses', 'B', 'A', 7],
  ])('assignment collision resolves via pull + retry (%s)', async (_n, first, second, winner) => {
    const remote = new FakeRemote();
    const devs: Record<string, ReturnType<typeof device>> = { A: device(remote), B: device(remote) };
    const amounts: Record<string, number> = { [first]: 5, [second]: 7 };
    // Both devices assign the same (category, month) offline with different ids; `second` later.
    await devs[first].repo.upsert<Assignment>('assignments', { categoryId: 'c', month: '2026-12', amountIqd: amounts[first] });
    await new Promise((r) => setTimeout(r, 5));
    await devs[second].repo.upsert<Assignment>('assignments', { categoryId: 'c', month: '2026-12', amountIqd: amounts[second] });
    // A pushes first, so B always hits the server's unique index.
    expect((await devs.A.engine.syncNow()).status).toBe('idle');
    expect((await devs.B.engine.syncNow()).status).toBe('idle');
    expect((await devs.A.engine.syncNow()).status).toBe('idle');
    const live = remote.rows('assignments').filter((r) => !r.deleted);
    expect(live).toHaveLength(1);
    expect(live[0].amountIqd).toBe(winner);
    for (const d of [devs.A, devs.B]) {
      const rows = await d.repo.list<Assignment>('assignments');
      expect(rows).toEqual([live[0]]);
      expect(await readOutbox(d.db, 10)).toEqual([]);
    }
  });

  test('assignment unique violation that survives the retry leaves the outbox and reports error', async () => {
    const remote = new FakeRemote();
    const { db, repo, engine } = device(remote);
    await repo.upsert<Assignment>('assignments', { categoryId: 'c', month: '2026-12', amountIqd: 5 });
    const p = await repo.upsert<Payee>('payees', { name: 'Shop', defaultCategoryId: null });
    remote.forceUnique = true;
    const r = await engine.syncNow();
    expect(r.status).toBe('error');
    expect((engine.lastError as any).code).toBe('23505');
    expect(remote.pushes.filter((x) => x.table === 'assignments')).toHaveLength(2);
    expect(remote.get('payees', p.id)).toEqual(p); // other tables still sync
    expect(await readOutbox(db, 10)).toEqual([
      expect.objectContaining({ table: 'assignments' }),
    ]);
    // The cursor is reset so the next sync re-pulls every assignment.
    expect(await getSetting(db, 'sync.cursor.assignments')).toBe('');
    remote.pulls = [];
    await engine.syncNow();
    expect(remote.pulls.find((x) => x.table === 'assignments')!.cursor).toBeNull();
    // Reset once only while still stuck: the cursor advances again afterwards.
    remote.seed('assignments', { id: 'x', budgetId: BUDGET, categoryId: 'other', month: '2026-12', amountIqd: 1, updatedAt: iso(1e12), deleted: false });
    await engine.syncNow();
    expect(await getSetting(db, 'sync.cursor.assignments')).toBe(iso(remote.now));
  });

  test('a push rejected by the server does not block other tables or the pull', async () => {
    class Rejecting extends FakeRemote {
      async push(table: string, rows: Row[]) {
        if (table === 'accounts')
          throw Object.assign(new Error('violates check constraint'), { code: '23514' });
        return super.push(table, rows);
      }
    }
    const remote = new Rejecting();
    const { db, repo, engine } = device(remote);
    const p = await repo.upsert<Payee>('payees', { name: 'Shop', defaultCategoryId: null });
    await repo.upsert<Account>('accounts', { ...acct });
    const theirs = { id: 'r1', budgetId: BUDGET, name: 'Remote', defaultCategoryId: null, updatedAt: iso(1e12), deleted: false };
    remote.seed('payees', theirs);
    const r = await engine.syncNow();
    expect(r.status).toBe('error');
    expect((engine.lastError as any).code).toBe('23514');
    expect(remote.get('payees', p.id)).toEqual(p); // later table still pushed
    expect(await repo.get('payees', 'r1')).toEqual(theirs); // pull still ran
    expect(await readOutbox(db, 10)).toEqual([expect.objectContaining({ table: 'accounts' })]);
  });

  test('syncNow is single-flight', async () => {
    const remote = new FakeRemote();
    const { repo, engine } = device(remote);
    await repo.upsert<Account>('accounts', { ...acct });
    const p1 = engine.syncNow();
    const p2 = engine.syncNow();
    expect(p2).toBe(p1);
    await p1;
    expect(remote.pushes).toHaveLength(1);
    expect(engine.syncNow()).not.toBe(p1);
  });

  test('status$ emits syncing then idle/offline/error', async () => {
    const remote = new FakeRemote();
    const { repo, engine } = device(remote);
    const seen: SyncStatus[] = [];
    const off = engine.status$.subscribe((s) => seen.push(s));
    await engine.syncNow();
    remote.offline = true;
    await repo.upsert<Account>('accounts', { ...acct });
    await engine.syncNow();
    remote.offline = false;
    remote.failAfterStore = 1;
    await engine.syncNow();
    off();
    await engine.syncNow();
    expect(seen).toEqual(['idle', 'syncing', 'idle', 'syncing', 'offline', 'syncing', 'error']);
  });

  describe('start()', () => {
    beforeEach(() => jest.useFakeTimers({ doNotFake: ['nextTick', 'setImmediate', 'queueMicrotask'] }));
    afterEach(() => jest.useRealTimers());

    /** Wait for an in-flight sync (if any) to finish, without starting one. */
    async function settle(engine: { status: SyncStatus }) {
      for (let i = 0; i < 200; i++) {
        await new Promise((r) => setImmediate(r));
        if (engine.status !== 'syncing') return;
      }
      throw new Error('sync did not settle');
    }

    function appState() {
      let cb: ((s: string) => void) | null = null;
      return {
        addEventListener: (_t: 'change', fn: (s: string) => void) => {
          cb = fn;
          return { remove: () => (cb = null) };
        },
        emit: (s: string) => cb?.(s),
        get listening() {
          return cb !== null;
        },
      };
    }

    test('syncs on start, foreground, 2 s after local writes, every 60 s; stop() clears', async () => {
      const remote = new FakeRemote();
      const app = appState();
      const { repo, engine } = device(remote, ALL, { appState: app });
      let syncs = 0;
      engine.status$.subscribe((s) => s === 'syncing' && syncs++);
      engine.start();
      await settle(engine); // the start sync
      expect(syncs).toBe(1);

      await repo.upsert<Account>('accounts', { ...acct });
      await jest.advanceTimersByTimeAsync(1999);
      expect(syncs).toBe(1);
      await jest.advanceTimersByTimeAsync(1);
      await settle(engine);
      expect(syncs).toBe(2);
      expect(remote.rows('accounts')).toHaveLength(1);

      // Several writes within 2 s collapse into one sync.
      await repo.upsert<Account>('accounts', { ...acct, name: 'x' });
      await jest.advanceTimersByTimeAsync(1000);
      await repo.upsert<Account>('accounts', { ...acct, name: 'y' });
      await jest.advanceTimersByTimeAsync(2000);
      await settle(engine);
      expect(syncs).toBe(3);

      app.emit('background');
      app.emit('active');
      await settle(engine);
      expect(syncs).toBe(4);

      await jest.advanceTimersByTimeAsync(60_000);
      await settle(engine);
      expect(syncs).toBe(5);

      engine.stop();
      expect(app.listening).toBe(false);
      await repo.upsert<Account>('accounts', { ...acct, name: 'z' });
      await jest.advanceTimersByTimeAsync(120_000);
      app.emit('active');
      expect(syncs).toBe(5);
    });

    test('rows applied by a pull do not schedule another sync', async () => {
      const remote = new FakeRemote();
      const { repo, engine } = device(remote, ALL, { appState: appState() });
      remote.seed('accounts', { ...acct, id: 'r1', budgetId: BUDGET, updatedAt: iso(1e12), deleted: false });
      let syncs = 0;
      engine.status$.subscribe((s) => s === 'syncing' && syncs++);
      const changes: string[] = [];
      repo.onChange((t) => changes.push(t));
      engine.start();
      await settle(engine);
      expect(changes).toEqual(['accounts']);
      await jest.advanceTimersByTimeAsync(5000);
      expect(syncs).toBe(1);
      engine.stop();
    });

    test('a local write made during a sync is pushed by a follow-up sync', async () => {
      const remote = new FakeRemote();
      const { repo, engine } = device(remote, ALL, { appState: appState() });
      engine.start();
      const running = engine.syncNow();
      const a = await repo.upsert<Account>('accounts', { ...acct }); // lands mid-sync
      await running;
      expect(remote.get('accounts', a.id)).toBeUndefined(); // missed by the running sync
      await jest.advanceTimersByTimeAsync(2000);
      await settle(engine);
      expect(remote.get('accounts', a.id)).toEqual(a);
      engine.stop();
    });

    test('offline at a tick is retried on the next tick', async () => {
      const remote = new FakeRemote();
      const { repo, engine } = device(remote, ALL, { appState: appState() });
      await repo.upsert<Account>('accounts', { ...acct });
      remote.offline = true;
      engine.start();
      await settle(engine);
      expect(engine.status).toBe('offline');
      remote.offline = false;
      await jest.advanceTimersByTimeAsync(60_000);
      await settle(engine);
      expect(engine.status).toBe('idle');
      expect(remote.rows('accounts')).toHaveLength(1);
      engine.stop();
    });
  });
});

// ---------------------------------------------------------------- supabaseRemote

type Call = { table: string; ops: [string, ...any[]][] };
type Reply = { data?: any; error?: { message: string; code?: string } | null; status?: number };

function fakeClient(respond: (c: Call) => Reply) {
  const calls: Call[] = [];
  const builder = (call: Call): any =>
    new Proxy(
      {},
      {
        get(_t, prop: string) {
          if (prop === 'then') {
            return (ok: any, fail: any) => {
              const r = respond(call);
              return Promise.resolve({
                data: r.data ?? null,
                error: r.error ?? null,
                status: r.status ?? (r.error ? 400 : 200),
              }).then(ok, fail);
            };
          }
          return (...args: any[]) => {
            call.ops.push([prop, ...args]);
            return builder(call);
          };
        },
      },
    );
  const client = {
    from(table: string) {
      const call: Call = { table, ops: [] };
      calls.push(call);
      return builder(call);
    },
    rpc(fn: string, args: any) {
      const call: Call = { table: `rpc:${fn}`, ops: [['rpc', args]] };
      calls.push(call);
      return builder(call);
    },
  };
  return { client: client as unknown as SupabaseClient, calls };
}
const op = (c: Call, name: string) => c.ops.find((o) => o[0] === name);
const ops = (c: Call, name: string) => c.ops.filter((o) => o[0] === name);

describe('look backfill on a synced device', () => {
  /** A device whose categories were synced with null looks (built before looks existed). */
  async function staleDevice() {
    const remote = new FakeRemote();
    const first = device(remote);
    const svc = createServices(first.repo, () => 1000);
    await svc.seedBudget('Home', ['Groceries', 'Rent']);
    for (const c of await first.repo.list<Category>('categories'))
      await first.repo.upsert<Category>('categories', { ...c, icon: null, color: null });
    expect((await first.engine.syncNow()).status).toBe('idle');
    // Another client (the web) has since given Groceries its own look.
    const groc = (await first.repo.list<Category>('categories')).find((c) => c.name === 'Groceries')!;
    const remoteGroc = { ...groc, icon: 'star', color: '#111111', updatedAt: iso(Date.now() + 60_000) };
    remote.seed('categories', remoteGroc);
    // A new app session: a fresh engine on the same database.
    const engine = createSyncEngine({ db: first.db, repo: first.repo, remote, budgetId: BUDGET, tables: ALL });
    return { remote, repo: first.repo, svc, engine, remoteGroc };
  }

  test('waits for the first successful sync, runs once, and leaves a look pulled from another client alone', async () => {
    const { remote, repo, svc, engine, remoteGroc } = await staleDevice();
    const fill = jest.fn(() => svc.fillMissingLooks());
    const off = backfillLooksAfterFirstSync(engine, fill);
    expect(fill).not.toHaveBeenCalled(); // nothing has synced in this session yet

    remote.offline = true;
    expect((await engine.syncNow()).status).toBe('offline');
    expect(fill).not.toHaveBeenCalled(); // a failed run does not count

    remote.offline = false;
    expect((await engine.syncNow()).status).toBe('idle');
    expect(fill).toHaveBeenCalledTimes(1);
    await fill.mock.results[0].value;

    const after = await repo.list<Category>('categories');
    // The pulled row is not rewritten: same look, same stamp as the other client's edit.
    expect(after.find((c) => c.id === remoteGroc.id)).toMatchObject({
      icon: 'star',
      color: '#111111',
      updatedAt: remoteGroc.updatedAt,
    });
    expect(after.filter((c) => c.id !== remoteGroc.id).every((c) => c.icon && c.color)).toBe(true);

    await engine.syncNow();
    expect(fill).toHaveBeenCalledTimes(1); // once per app session
    expect(remote.get('categories', remoteGroc.id)).toMatchObject({ icon: 'star', color: '#111111' });
    off();
  });

  test('unsubscribing before the first success means it never runs', async () => {
    const { engine } = await staleDevice();
    const fill = jest.fn(async () => 0);
    backfillLooksAfterFirstSync(engine, fill)();
    await engine.syncNow();
    expect(fill).not.toHaveBeenCalled();
  });
});

describe('supabaseRemote', () => {
  const local = {
    id: 'a1',
    budgetId: BUDGET,
    updatedAt: '2026-12-09T10:00:00.000Z',
    deleted: false,
    name: 'Cash',
    defaultCategoryId: null,
  };

  test('push upserts snake_case on id, returns server rows newer than pushed as rejectedNewer', async () => {
    const { client, calls } = fakeClient((c) => ({
      data: op(c, 'upsert')![1].map((r: Row) => ({
        ...r,
        name: r.id === 'a2' ? 'server' : r.name,
        updated_at: r.id === 'a2' ? '2026-12-09T11:00:00.5+00:00' : r.updated_at.replace('Z', '+00:00'),
        server_updated_at: '2026-12-09T12:00:00.123456+00:00',
      })),
    }));
    const remote = supabaseRemote(client, BUDGET);
    const res = await remote.push('payees', [local, { ...local, id: 'a2' }]);
    expect(calls[0].table).toBe('payees');
    const [, rows, opts] = op(calls[0], 'upsert')!;
    expect(opts).toEqual({ onConflict: 'id' });
    expect(rows[0]).toEqual({
      id: 'a1',
      budget_id: BUDGET,
      updated_at: local.updatedAt,
      deleted: false,
      name: 'Cash',
      default_category_id: null,
    });
    expect(op(calls[0], 'select')).toBeDefined();
    expect(res.rejectedNewer).toEqual([
      { ...local, id: 'a2', name: 'server', updatedAt: '2026-12-09T11:00:00.500Z' },
    ]);
    expect(res.applied).toEqual([local]);
  });

  test('network failures throw TypeError; Postgres errors keep their code', async () => {
    const net = fakeClient(() => ({ error: { message: 'TypeError: fetch failed' }, status: 0 }));
    await expect(supabaseRemote(net.client, BUDGET).push('payees', [local])).rejects.toBeInstanceOf(TypeError);
    await expect(supabaseRemote(net.client, BUDGET).pullSince('payees', null)).rejects.toBeInstanceOf(TypeError);
    const dup = fakeClient(() => ({ error: { message: 'duplicate key', code: '23505' } }));
    await expect(supabaseRemote(dup.client, BUDGET).push('assignments', [local])).rejects.toMatchObject({
      code: '23505',
    });
  });

  test('ensureBudget calls create_budget', async () => {
    const { client, calls } = fakeClient(() => ({ data: null }));
    await supabaseRemote(client, BUDGET).ensureBudget!('Home');
    expect(calls).toEqual([{ table: 'rpc:create_budget', ops: [['rpc', { p_id: BUDGET, p_name: 'Home' }]] }]);
  });

  test('pullSince: 5 s overlap, budget scoped, ordered pages of 500, keyset continuation', async () => {
    const srv = (id: string, sua: string) => ({
      id,
      budget_id: BUDGET,
      updated_at: '2026-12-09T10:00:00+00:00',
      deleted: false,
      name: 'n',
      default_category_id: null,
      server_updated_at: sua,
    });
    let reply: Row[] = [];
    const { client, calls } = fakeClient(() => ({ data: reply }));
    const remote = supabaseRemote(client, BUDGET);

    reply = [srv('a', '2026-12-09T12:00:00.100001+00:00'), srv('b', '2026-12-09T12:00:01.200002+00:00')];
    const r1 = await remote.pullSince('payees', '2026-12-09T12:00:05.000001+00:00');
    expect(op(calls[0], 'eq')).toEqual(['eq', 'budget_id', BUDGET]);
    expect(op(calls[0], 'gt')).toEqual(['gt', 'server_updated_at', '2026-12-09T12:00:00.000Z']);
    expect(ops(calls[0], 'order')).toEqual([
      ['order', 'server_updated_at', { ascending: true }],
      ['order', 'id', { ascending: true }],
    ]);
    expect(op(calls[0], 'limit')).toEqual(['limit', 500]);
    expect(r1.rows[0]).toEqual({
      id: 'a',
      budgetId: BUDGET,
      updatedAt: '2026-12-09T10:00:00.000Z',
      deleted: false,
      name: 'n',
      defaultCategoryId: null,
    });
    // Only overlap rows came back: the cursor never moves backwards.
    expect(r1).toMatchObject({ cursor: '2026-12-09T12:00:05.000001+00:00', more: false });

    reply = Array.from({ length: 500 }, (_, i) => srv(`r${String(i).padStart(3, '0')}`, '2026-12-09T13:00:00.123456+00:00'));
    const r2 = await remote.pullSince('payees', null);
    expect(op(calls[1], 'gt')).toBeUndefined();
    expect(r2).toMatchObject({ cursor: '2026-12-09T13:00:00.123456+00:00|r499', more: true });

    reply = [srv('s', '2026-12-09T13:00:02+00:00')];
    const r3 = await remote.pullSince('payees', r2.cursor);
    expect(op(calls[2], 'or')).toEqual([
      'or',
      'server_updated_at.gt."2026-12-09T13:00:00.123456+00:00",and(server_updated_at.eq."2026-12-09T13:00:00.123456+00:00",id.gt.r499)',
    ]);
    expect(r3).toMatchObject({ cursor: '2026-12-09T13:00:02+00:00', more: false });

    reply = [];
    expect(await remote.pullSince('payees', r2.cursor)).toEqual({
      rows: [],
      cursor: '2026-12-09T13:00:00.123456+00:00',
      more: false,
    });
  });
});
