/**
 * @jest-environment node
 */
import { ALL_TABLES } from '../../src/data/repository';
import { createSyncEngine, supabaseRemote } from '../../src/data/sync/syncEngine';
import { parseMoneyLover } from '../../src/domain/moneyLover';
import { rowId, suggestMapping } from '../../src/domain/importPlan';
import { decodeText } from '../../src/domain/textDecode';
import { createSupabaseRepository } from '../../src/data/supabaseRepository';
import { readFileSync } from 'fs';
import { readBudget, replaceBudget } from '../../src/data/restore';
import { readOutbox } from '../../src/data/sqliteRepository';
import { type BackupRows, readBackup } from '../../src/domain/backup';
import type { Account, Assignment, Category, Payee, ScheduledTransaction, Transaction } from '../../src/domain/types';
import { prepareRestore } from '../../src/features/restore/restore';
import { occurrenceId } from '../../src/domain/schedule';
import { exportJson } from '../../src/platform/export';
import { memoryFolder } from '../support/copyFolder';
import { BUDGET } from '../support/fullBudget';
import { contentOf, type Phone, type PgServer, pgServer, phone } from '../support/pgServer';

type Row = Record<string, any>;
const DAY = '2026-12-23';
jest.setTimeout(30_000);
let server: PgServer;
beforeAll(async () => void (server = await pgServer()), 60_000);
beforeEach(() => server.restart(), 20_000);
afterEach(() => jest.restoreAllMocks());
afterAll(() => server.close());

const onPhone = (p: Phone) => contentOf((t) => p.repo.list(t));
const onServer = () => contentOf((t) => server.rows(t));
const inFile = (rows: BackupRows) => contentOf(async (t) => rows[t] as Row[]);
const clean = async (...phones: Phone[]) => {
  for (const p of phones) expect(await p.sync()).toMatchObject({ status: 'idle' });
};
const only = async <T>(p: Phone, t: any, where?: Partial<T>) => (await p.repo.list<T>(t, where))[0];

async function restore(p: Phone, text: string) {
  const r = await prepareRestore(
    { db: p.db, budgetId: BUDGET, sync: { enabled: true, syncNow: () => p.sync() }, settle: async () => {}, folder: async () => memoryFolder().folder },
    text,
  );
  await r.replace();
}

/** Two phones with one budget, and a backup of it; then changes on both. */
async function twoPhones() {
  const a = await phone(server, BUDGET);
  const s = a.services;
  await s.seedBudget('Home', ['Rent', 'Groceries', 'Fuel']);
  const cash = await s.createAccount({ name: 'Cash', type: 'cash', currency: 'IQD', startingBalance: 1_000 });
  const card = await s.createAccount({ name: 'Card', type: 'card', currency: 'IQD', startingBalance: 0 });
  const cat = async (name: string) => (await only<Category>(a, 'categories', { name })).id;
  const [rent, groceries, fuel] = [await cat('Rent'), await cat('Groceries'), await cat('Fuel')];
  for (const c of [rent, groceries]) await s.assign(c, '2026-12', 100);
  const pay = await s.addTransaction({ accountId: cash.id, date: '2026-12-01', amount: -5, payeeName: 'Shop', categoryId: groceries });
  const [from, to] = await s.addTransfer({ fromAccountId: cash.id, toAccountId: card.id, amount: 50, date: '2026-12-02' });
  const split = await s.addTransaction({ accountId: cash.id, date: '2026-12-03', amount: -9, splits: [{ categoryId: rent, amount: -4 }, { categoryId: fuel, amount: -5 }] });
  await s.createSchedule({ accountId: cash.id, amount: -3, rule: { freq: 'month', every: 1 }, startDate: '2026-12-20', remind: false }, DAY);
  const text = await exportJson(a.repo, new Date());
  const { rows } = await readBackup(text);
  await clean(a);
  const b = await phone(server, BUDGET);
  await clean(b);
  expect(await onPhone(b)).toEqual(await onPhone(a));
  return { a, b, text, rows, cash, card, rent, groceries, fuel, pay, from, to, split };
}

/** Changes in many tables after the backup, on A. */
async function changesAfter({ a, cash, card, rent, groceries, fuel, pay, split }: Awaited<ReturnType<typeof twoPhones>>) {
  const s = a.services;
  await s.deleteTransaction(pay.id);
  await s.addTransaction({ accountId: cash.id, date: '2026-12-22', amount: -7, payeeName: 'Later', categoryId: fuel });
  await s.replaceSplits(split.id, { amount: -9, splits: [{ categoryId: rent, amount: -8 }, { categoryId: groceries, amount: -1 }] });
  await s.addTransfer({ fromAccountId: card.id, toAccountId: cash.id, amount: 1, date: '2026-12-22' });
  // An assignment that is deleted and made again under another id, one that is new, and one that is gone.
  const [old] = await a.repo.list<Assignment>('assignments', { categoryId: rent });
  await a.repo.softDelete('assignments', old.id);
  await s.assign(rent, '2026-12', 1);
  await s.assign(fuel, '2026-12', 2);
  const [gone] = await a.repo.list<Assignment>('assignments', { categoryId: groceries });
  await a.repo.softDelete('assignments', gone.id);
  await a.repo.upsert<Category>('categories', { ...(await only<Category>(a, 'categories', { id: fuel })), name: 'Petrol' });
}

test('both phones and the server hold exactly the rows of the file, and no push is refused', async () => {
  const t = await twoPhones();
  await changesAfter(t);
  await clean(t.a, t.b);
  expect(await onPhone(t.a)).not.toEqual(await inFile(t.rows));
  await restore(t.a, t.text);
  await clean(t.a, t.b);
  for (const have of [await onPhone(t.a), await onPhone(t.b), await onServer()]) expect(have).toEqual(await inFile(t.rows));
  expect(await readOutbox(t.a.db, 1)).toEqual([]);
  expect(server.net.refused).toEqual([]);
  // Settled: another round writes nothing.
  server.net.reset();
  await clean(t.b, t.a);
  expect(server.net.pushes).toEqual([]);
});

test('a push that is cut off at any point is finished by the next sync, and until then the server loses no row of the file', async () => {
  let done = false;
  for (let n = 0; !done; n++) {
    await server.restart();
    const t = await twoPhones();
    await changesAfter(t);
    // Rows for more than one batch.
    for (let i = 0; i < 230; i++) await t.a.repo.upsert<Payee>('payees', { name: `P${i}`, defaultCategoryId: null });
    await clean(t.a);
    const had = await onServer();
    await restore(t.a, t.text);
    server.net.reset();
    server.net.pushesLeft = n;
    done = (await t.a.sync())!.status === 'idle';
    const half = await onServer();
    const wanted = await inFile(t.rows);
    for (const table of ALL_TABLES) {
      const [now, before] = [half, had].map((c) => new Set(c[table].map((r) => r.id)));
      expect([n, table, wanted[table].filter((r) => before.has(r.id) && !now.has(r.id))]).toEqual([n, table, []]);
    }
    // The other phone meets this half, and enters what is due as it does on every start.
    await clean(...(done ? [t.b] : []));
    if (!done) {
      server.net.pushesLeft = Infinity;
      await clean(t.b);
      await t.b.services.autoEnterDue(DAY);
    }
    await clean(t.a, t.b, t.a);
    for (const have of [await onPhone(t.a), await onPhone(t.b), await onServer()]) expect(have).toEqual(await inFile(t.rows));
    expect(server.net.refused).toEqual([]);
    expect(n).toBeLessThan(60);
  }
}, 120_000);

test('the edits of a phone that was offline lose, also on rows that are equal in the file, so no transfer is torn', async () => {
  const t = await twoPhones();
  const { a, b } = t;
  await a.services.deleteTransaction(t.pay.id);
  await a.services.addTransaction({ accountId: t.cash.id, date: '2026-12-21', amount: -70 });
  await clean(a);
  // Meanwhile, offline: a transfer, a payment that was deleted elsewhere, an account, an assignment, a deletion.
  await b.services.updateTransfer(t.from.id, { fromAccountId: t.cash.id, toAccountId: t.card.id, amount: 77, date: '2026-12-05' });
  await b.services.updateTransaction(t.pay.id, { name: 'mine' });
  await b.repo.upsert<Account>('accounts', { ...(await only<Account>(b, 'accounts', { id: t.card.id })), name: 'Mine' });
  await b.services.assign(t.rent, '2026-12', 999);
  await b.services.deleteTransaction(t.split.id);
  await restore(a, t.text);
  await clean(a, b, a);
  for (const have of [await onPhone(a), await onPhone(b), await onServer()]) expect(have).toEqual(await inFile(t.rows));
});

test('a payment that was not in the file, deleted before the restore and edited by an offline phone, stays deleted', async () => {
  const t = await twoPhones();
  const extra = await t.a.services.addTransaction({ accountId: t.cash.id, date: '2026-12-21', amount: -70 });
  await clean(t.a, t.b);
  await t.a.services.deleteTransaction(extra.id);
  await clean(t.a);
  await t.b.services.updateTransaction(extra.id, { name: 'mine' });
  await restore(t.a, t.text);
  await clean(t.a, t.b, t.a);
  for (const have of [await onPhone(t.a), await onPhone(t.b), await onServer()]) expect(have).toEqual(await inFile(t.rows));
});

test('rows deleted or edited by a phone whose clock is years ahead come back as they were', async () => {
  const t = await twoPhones();
  const clock = jest.spyOn(Date, 'now').mockReturnValue(Date.parse('2031-01-01T00:00:00Z'));
  await t.b.services.deleteTransaction(t.pay.id);
  await t.b.services.updateTransaction(t.split.id, { name: 'ahead' });
  clock.mockRestore();
  await clean(t.b);
  await restore(t.a, t.text);
  await clean(t.a, t.b);
  for (const have of [await onPhone(t.a), await onPhone(t.b), await onServer()]) expect(have).toEqual(await inFile(t.rows));
});

test('a new payment of a phone that was offline arrives after the restore: nobody could know of it', async () => {
  const t = await twoPhones();
  const mine = await t.b.services.addTransaction({ accountId: t.cash.id, date: '2026-12-22', amount: -8 });
  await restore(t.a, t.text);
  await clean(t.a, t.b, t.a);
  const ids = (await t.a.repo.list<Transaction>('transactions')).map((r) => r.id);
  expect(ids.sort()).toEqual([...t.rows.transactions.map((r) => r.id), mine.id].sort());
});

test('a second budget row from setting up does not stand in the way', async () => {
  const t = await twoPhones();
  t.a.sqlite.prepare("insert into budgets (id, budget_id, updated_at, deleted, name, base_currency) select ?, ?, updated_at, 0, 'First try', base_currency from budgets")
    .run('01900000-0000-7000-8000-0000000000ff', '01900000-0000-7000-8000-0000000000ff');
  t.a.sqlite.prepare("insert into outbox (table_name, row_id, updated_at) select 'budgets', id, updated_at from budgets where name = 'First try'").run();
  await changesAfter(t);
  await restore(t.a, t.text);
  await clean(t.a, t.b);
  for (const have of [await onPhone(t.b), await onServer()]) expect(have).toEqual(await inFile(t.rows));
});

test('a budget that was restored before it ever synced is uploaded whole', async () => {
  const p = await phone(null, BUDGET);
  await p.services.seedBudget('Home', ['Rent']);
  const text = await exportJson(p.repo, new Date());
  await p.services.createAccount({ name: 'Cash', type: 'cash', currency: 'IQD', startingBalance: 4 });
  const r = await prepareRestore(
    { db: p.db, budgetId: BUDGET, sync: { enabled: false, syncNow: async () => undefined }, settle: async () => {}, folder: async () => memoryFolder().folder },
    text,
  );
  await r.replace();
  const engine = createSyncEngine({ db: p.db, repo: p.repo, remote: supabaseRemote(server.client, BUDGET), budgetId: BUDGET });
  expect(await engine.syncNow()).toMatchObject({ status: 'idle' });
  expect(await onServer()).toEqual(await inFile((await readBackup(text)).rows));
});

/** A row as sent: L(ive), D(eleted), or S(chedule). */
const kinds = () =>
  server.net.pushes.flatMap((p) => p.rows.map((r) => (p.table === 'scheduled_transactions' ? 'S' : r.deleted ? 'D' : 'L'))).join('');

/** January's rent was entered early, after the backup. With `many`, more rows than one batch, before the backup and after it. */
async function rentedEarly(many = false) {
  const a = await phone(server, BUDGET);
  const s = a.services;
  await s.seedBudget('Home', ['Rent']);
  const cash = await s.createAccount({ name: 'Cash', type: 'cash', currency: 'IQD', startingBalance: 0 });
  const rent = await s.createSchedule({ accountId: cash.id, amount: -500, rule: { freq: 'month', every: 1 }, startDate: '2026-12-01', remind: false }, '2026-12-05');
  const row = { accountId: cash.id, amount: -1, amountIqd: -1, rateMilli: 1000, time: null, payeeId: null, categoryId: null, name: null, kind: 'normal',
    transferPeerId: null, transferAccountId: null, cleared: 'cleared', approved: true, categorySource: 'manual', flag: null, scheduleId: null } as const;
  const old = await a.repo.upsertMany<Transaction>('transactions', Array.from({ length: many ? 230 : 4 }, () => ({ ...row, date: '2026-12-10' })));
  const text = await exportJson(a.repo, new Date());
  await s.enterNow(rent.id, '2026-12-22');
  await a.repo.transaction(async (tx) => {
    for (const t of old.slice(0, old.length / 2)) await tx.softDelete('transactions', t.id);
  });
  await a.repo.upsertMany<Transaction>('transactions', Array.from({ length: many ? 210 : 3 }, () => ({ ...row, date: '2026-12-11' })));
  await clean(a);
  const b = await phone(server, BUDGET);
  await clean(b);
  const january = occurrenceId(rent.id, '2027-01-01');
  /** Both phones agree, and January is there after its day has come. */
  const expectJanuary = async (day = '2027-01-03') => {
    await clean(a, b, a);
    await b.services.autoEnterDue(day);
    await clean(b, a);
    await a.services.autoEnterDue(day);
    await clean(a, b);
    for (const p of [a, b]) expect(await p.repo.get<Transaction>('transactions', january)).toMatchObject({ approved: false, amount: -500 });
    expect(await onPhone(a)).toEqual(await onPhone(b));
    expect(await onServer()).toEqual(await onPhone(a));
  };
  return { a, b, cash, rent, text, january, expectJanuary };
}

test('on the wire: all rows of the file, then all deletions, then the schedules', async () => {
  const { a, text } = await rentedEarly(true);
  await restore(a, text);
  server.net.reset();
  await clean(a);
  expect(kinds()).toMatch(/^L{230,}D{200,}S+$/);
  expect(server.net.refused).toEqual([]);
  // Afterwards everyday syncing is as before: one request per table.
  server.net.reset();
  await a.services.addTransaction({ accountId: (await only<Account>(a, 'accounts')).id, date: DAY, amount: -3 });
  await clean(a);
  expect(server.net.pushes.map((p) => p.table)).toEqual(['transactions']);
});

test('what the owner does while the upload is not finished goes with it, in the same order', async () => {
  const { a, b, cash, rent, text } = await rentedEarly(true);
  await restore(a, text);
  server.net.reset();
  server.net.pushesLeft = 4;
  expect(await a.sync()).toMatchObject({ status: 'offline' });
  const [first] = await a.repo.list<Transaction>('transactions');
  await a.services.deleteTransaction(first.id, { force: true });
  await a.services.updateSchedule(rent.id, { amount: -600 }, DAY);
  await a.services.addTransaction({ accountId: cash.id, date: DAY, amount: -3 });
  server.net.pushesLeft = Infinity;
  await clean(a, b);
  expect(kinds()).toMatch(/^L+D+S+$/);
  expect(await onPhone(b)).toEqual(await onPhone(a));
});

test('an assignment made again before the upload is finished does not block it', async () => {
  const t = await twoPhones();
  await t.a.services.assign(t.fuel, '2026-12', 2); // not in the file
  await clean(t.a, t.b);
  await restore(t.a, t.text);
  await t.a.services.assign(t.fuel, '2026-12', 3); // the server still has the other one, and its deletion waits
  await clean(t.a, t.b, t.a);
  for (const p of [t.a, t.b]) expect((await p.repo.list<Assignment>('assignments', { categoryId: t.fuel })).map((x) => x.amountIqd)).toEqual([3]);
  expect(await onServer()).toEqual(await onPhone(t.a));
});

test('while the server refuses a batch of rows, nothing is deleted there and no schedule is sent', async () => {
  const { a, text, expectJanuary } = await rentedEarly(true);
  await restore(a, text);
  server.net.reset();
  let refusals = 0;
  server.net.refuse = (table) => (table === 'transactions' && refusals++ === 0 ? 'canceling statement due to statement timeout' : null);
  expect(await a.sync()).toMatchObject({ status: 'error' });
  expect(kinds()).toMatch(/^L+$/);
  server.net.reset();
  let isDeletionRefused = false;
  server.net.refuse = (table, rows) => (!isDeletionRefused && table === 'transactions' && rows[0].deleted ? ((isDeletionRefused = true), 'timeout') : null);
  expect(await a.sync()).toMatchObject({ status: 'error' });
  expect(kinds()).not.toContain('S');
  await expectJanuary();
});

test('a schedule that another phone moved on meanwhile does not come in while the upload is not finished', async () => {
  const { a, b, text, expectJanuary } = await rentedEarly();
  await restore(a, text);
  await b.services.autoEnterDue('2027-02-02'); // from the old schedule: February, since January is entered
  await clean(b);
  server.net.refuse = (table, rows) => (table === 'transactions' && rows[0].deleted ? 'timeout' : null);
  expect(await a.sync()).toMatchObject({ status: 'error' });
  server.net.reset();
  await expectJanuary('2027-02-02');
});

test('a restore in the middle of a sync: nothing of it goes out in the order of that sync', async () => {
  const { a, cash, rent, text, expectJanuary } = await rentedEarly();
  await a.repo.upsert<Account>('accounts', { ...(await only<Account>(a, 'accounts', { id: cash.id })), name: 'Other' });
  await a.services.updateSchedule(rent.id, { remind: true }, DAY);
  server.net.reset();
  let isIn = false;
  server.net.onPush = async () => {
    if (isIn) return;
    isIn = true;
    await replaceBudget(a.db, BUDGET, await readBudget(a.db, BUDGET), (await readBackup(text)).rows);
  };
  await clean(a);
  expect(kinds()).toMatch(/^L+D+S+$/);
  await expectJanuary();
});

test('an upload cut off at any point, and the other phone alone on the day: January is not lost', async () => {
  let isDone = false;
  for (let n = 0; !isDone; n++) {
    await server.restart();
    const { a, b, text, expectJanuary } = await rentedEarly();
    const inText = new Set((await readBackup(text)).rows.transactions.map((r) => r.id));
    const kept = (await b.repo.list<Transaction>('transactions')).map((r) => r.id).filter((id) => inText.has(id));
    await restore(a, text);
    server.net.reset();
    server.net.pushesLeft = n;
    isDone = (await a.sync())!.status === 'idle';
    server.net.reset();
    await clean(b);
    // Never emptied: what was there before and is in the file.
    const there = new Set((await b.repo.list<Transaction>('transactions')).map((r) => r.id));
    expect(kept.filter((id) => !there.has(id))).toEqual([]);
    // January, and in half of the rounds February too, which the old schedule enters.
    const day = n % 2 ? '2027-01-02' : '2027-02-02';
    await b.services.autoEnterDue(day);
    await clean(b);
    await expectJanuary(day);
    expect(n).toBeLessThan(40);
  }
}, 120_000);

test('a download cut off at any point, and the phone alone on the day: January is not lost', async () => {
  let isDone = false;
  for (let n = 0; !isDone; n++) {
    await server.restart();
    const { a, b, rent, text, expectJanuary } = await rentedEarly();
    // An older edit of its own, which the server answers with the newer row.
    await b.repo.upsert<ScheduledTransaction>('scheduled_transactions', { ...(await only<ScheduledTransaction>(b, 'scheduled_transactions', { id: rent.id })), remind: true });
    await restore(a, text);
    await clean(a);
    server.net.reset();
    server.net.pullsLeft = n;
    isDone = (await b.sync())!.status === 'idle';
    server.net.pullsLeft = Infinity;
    await b.services.autoEnterDue('2027-01-02');
    await expectJanuary('2027-01-02');
    expect(n).toBeLessThan(40);
  }
}, 120_000);

test('a download while the upload goes on: a schedule never comes before what became of its payments', async () => {
  const { a, b, text, january } = await rentedEarly();
  await restore(a, text);
  server.net.reset();
  server.net.pushesLeft = 5; // some rows, no deletion of January yet
  await a.sync();
  server.net.pushesLeft = Infinity;
  // The rest arrives while the other phone is between two of its requests.
  const from = server.client.from.bind(server.client) as any;
  let isIn = false;
  const spy = jest.spyOn(server.client as any, 'from').mockImplementation(((table: any) => {
    const q = from(table);
    if (isIn || table !== 'subtransactions') return q;
    return { ...q, select: (...args: any[]) => {
      const x = q.select(...args);
      const limit = x.limit;
      x.limit = async (n: number) => {
        if (!isIn) {
          isIn = true;
          await clean(a);
        }
        return limit(n);
      };
      return x;
    } };
  }) as any);
  await clean(b);
  spy.mockRestore();
  const schedule = await only<ScheduledTransaction>(b, 'scheduled_transactions');
  const isRewound = schedule.nextDate === '2027-01-01';
  if (isRewound) expect(await b.repo.get('transactions', january)).toBeNull();
  expect(isIn).toBe(true);
});

test('a file that was imported after the backup can be imported again, on every device, without what was deleted by hand', async () => {
  const t = await twoPhones();
  const file = parseMoneyLover(decodeText(new Uint8Array(readFileSync('tests/fixtures/moneylover/semicolon-dmy.csv'))));
  const runImport = async (p: Phone) => p.services.runImport(file, suggestMapping(file, await p.repo.list('accounts'), await p.repo.list('categories')));
  const first = await runImport(t.a);
  expect(first.imported).toBeGreaterThan(3);
  const imported = (await t.a.repo.list<Transaction>('transactions')).filter((r) => file.rows.some((x) => rowId(BUDGET, x.key) === r.id));
  const byHand = imported.find((r) => r.kind === 'normal')!;
  await t.a.services.deleteTransaction(byHand.id, { force: true });
  await clean(t.a, t.b);
  await restore(t.a, t.text);
  await clean(t.a, t.b);
  // The other phone and the web know it as well.
  const web = createSupabaseRepository(server.client, BUDGET);
  const ids = imported.map((r) => r.id);
  for (const repo of [t.a.repo, t.b.repo, web]) {
    expect(await repo.existingIds('transactions', ids, { butUndone: true })).toEqual(new Set([byHand.id]));
    expect((await repo.existingIds('transactions', ids)).size).toBe(ids.length);
  }
  expect(await runImport(t.b)).toMatchObject({ imported: first.imported - 1, alreadyImported: first.alreadyImported + 1 });
  await clean(t.b, t.a);
  expect(await runImport(t.a)).toMatchObject({ imported: 0 });
  const back = await t.a.repo.list<Transaction>('transactions');
  expect(ids.filter((id) => back.some((r) => r.id === id)).sort()).toEqual(ids.filter((id) => id !== byHand.id).sort());
  expect(back.every((r) => r.flag === null)).toBe(true);
  // Deleted by hand now, it stays deleted.
  const again = back.find((r) => ids.includes(r.id) && r.kind === 'normal')!;
  await t.a.services.deleteTransaction(again.id, { force: true });
  expect(await runImport(t.a)).toMatchObject({ imported: 0 });
  expect(await onPhone(t.b)).toEqual(await onServer());
});

function randomFrom(seed: number) {
  let a = seed;
  return () => {
    a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

/** One change that the app can make. `isOffline`: only to rows that are there, since new ones arrive after a restore. */
async function change(p: Phone, random: () => number, isOffline: boolean) {
  const { repo, services: s } = p;
  const pick = <T,>(all: T[]): T => all[Math.floor(random() * all.length)];
  const amount = 1 + Math.floor(random() * 1000);
  const month = pick(['2026-11', '2026-12', '2027-01']);
  const date = `${month}-1${Math.floor(random() * 10)}`;
  const accounts = (await repo.list<Account>('accounts')).filter((a) => !a.closed);
  const categories = (await repo.list<Category>('categories')).filter((c) => !c.systemKey);
  const payments = await repo.list<Transaction>('transactions');
  const assigned = await repo.list<Assignment>('assignments');
  const schedules = (await repo.list<ScheduledTransaction>('scheduled_transactions')).filter((x) => x.nextDate !== null);
  const edits: (() => Promise<unknown>)[] = [
    async () => payments.length && s.deleteTransaction(pick(payments).id, { force: true }),
    async () => payments.length && s.updateTransaction(pick(payments).id, { flag: pick(['flag', null]), force: true }),
    async () => assigned.length && s.assign(pick(assigned).categoryId, pick(assigned).month, amount),
    async () => repo.upsert<Account>('accounts', { ...pick(accounts), name: `A${amount}` }),
    async () => assigned.length && repo.softDelete('assignments', pick(assigned).id),
    async () => schedules.length && s.skipNext(pick(schedules).id),
  ];
  const additions: (() => Promise<unknown>)[] = [
    () => s.addTransaction({ accountId: pick(accounts).id, date, amount: -amount, payeeName: `P${amount % 7}`, categoryId: pick(categories).id }),
    () => s.addTransaction({ accountId: pick(accounts).id, date, amount: -amount - 1, splits: [{ categoryId: pick(categories).id, amount: -amount }, { categoryId: pick(categories).id, amount: -1 }] }),
    () => s.addTransfer({ fromAccountId: accounts[0].id, toAccountId: accounts[1].id, amount, date }),
    () => s.assign(pick(categories).id, month, amount),
    () => s.createSchedule({ accountId: pick(accounts).id, amount: -amount, rule: { freq: 'month', every: 1 }, startDate: `2026-1${1 + (amount % 2)}-05`, remind: false }, DAY),
    async () => schedules.length && s.enterNow(pick(schedules).id, DAY),
    async () => categories.length > 3 && s.mergeCategories(categories[0].id, categories[1].id),
  ];
  // Rows drawn for an edit may not allow it (a closed account, one leg of a transfer): then there is no change.
  await pick(isOffline ? edits.slice(0, 2).concat(edits[3]) : [...edits, ...additions, ...additions])().catch(() => {});
}

test('any budget, any history: after a restore both phones and the server hold exactly the file', async () => {
  jest.spyOn(console, 'warn').mockImplementation(() => {});
  const rounds = Number(process.env.ROUNDS ?? 8);
  for (let seed = 1; seed <= rounds; seed++) {
    await server.restart();
    const random = randomFrom(seed);
    const many = async (n: number, p: () => Phone, isOffline = false) => {
      for (let i = 0; i < n; i++) await change(p(), random, isOffline);
    };
    const { a, b } = await twoPhones();
    const either = () => (random() < 0.5 ? a : b);
    await many(15, () => a);
    // What is due is entered already, so the restore adds nothing to the file.
    await a.services.autoEnterDue(DAY);
    const text = await exportJson(a.repo, new Date());
    const wanted = await inFile((await readBackup(text)).rows);
    for (let i = 0; i < 4; i++) {
      await many(5, either);
      await clean(either());
    }
    await clean(a, b, a, b);
    await many(4, () => b, true);
    await many(4, () => a);
    await restore(a, text);
    if (random() < 0.5) {
      server.net.pushesLeft = Math.floor(random() * 12);
      await a.sync();
      server.net.reset();
    }
    await clean(...(random() < 0.5 ? [a, b, a, b] : [b, a, b, a]));
    for (const [who, have] of [['a', await onPhone(a)], ['b', await onPhone(b)], ['server', await onServer()]] as const)
      expect([seed, who, have]).toEqual([seed, who, wanted]);
  }
}, 180_000);
