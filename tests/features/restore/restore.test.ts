/**
 * @jest-environment node
 */
import { ALL_TABLES } from '../../../src/data/repository';
import { CHANGED_MEANWHILE } from '../../../src/data/restore';
import { readOutbox } from '../../../src/data/sqliteRepository';
import { BACKUP_DAMAGED, countLater, readBackup, summarise } from '../../../src/domain/backup';
import type { BudgetSetting, Payee, Transaction } from '../../../src/domain/types';
import { COPY_FAILED, prepareRestore, RESTORE_FAILED, RESTORE_OFFLINE, RESTORE_SYNC_FAILED, type RestoreDeps } from '../../../src/features/restore/restore';
import { budgetSettingId } from '../../../src/domain/budgetSettings';
import { currentUndo, deleteWithUndo, takeUndo } from '../../../src/features/undo/undoOffer';
import { exportJson } from '../../../src/platform/export';
import { listCopies } from '../../../src/platform/restoreCopies';
import { memoryFolder } from '../../support/copyFolder';
import { BUDGET, emptyBudget, OTHER_BUDGET } from '../../support/fullBudget';
import { contentOf } from '../../support/pgServer';

type Row = Record<string, any>;
const NOW = new Date(2026, 11, 23, 12, 0);
beforeEach(() => jest.useFakeTimers({ now: NOW, doNotFake: ['setTimeout', 'setImmediate', 'queueMicrotask', 'nextTick'] }));
afterEach(() => {
  jest.useRealTimers();
  jest.restoreAllMocks();
});

/** A budget with one payment, a backup, and one payment after it. */
async function app(files: Record<string, string> = {}) {
  const b = await emptyBudget();
  const cash = await b.services.createAccount({ name: 'Cash', type: 'cash', currency: 'IQD', startingBalance: 1_000 });
  await b.services.addTransaction({ accountId: cash.id, date: '2026-12-01', amount: -5, payeeName: 'Shop 🍞' });
  const text = await exportJson(b.repo, NOW);
  await b.services.addTransaction({ accountId: cash.id, date: '2027-01-02', amount: -7 });
  const disk = memoryFolder(files);
  const log: string[] = [];
  const deps: RestoreDeps = {
    db: b.db as never,
    budgetId: BUDGET,
    sync: { enabled: true, syncNow: jest.fn(async () => (log.push('sync'), { status: 'idle' })) },
    settle: jest.fn(async () => void log.push('settle')),
    folder: async () => disk.folder,
  };
  const content = () => contentOf((t) => b.repo.list(t));
  const add = () => b.services.addTransaction({ accountId: cash.id, date: '2026-12-20', amount: -1 });
  return { ...b, cash, text, disk, deps, log, content, add };
}
const copiesOf = (a: { disk: ReturnType<typeof memoryFolder> }) => listCopies(a.disk.folder).map((c) => c.name);

test('shows both sides, then copies, then replaces', async () => {
  const a = await app();
  const before = await a.content();
  const r = await prepareRestore(a.deps, a.text);
  const file = await readBackup(a.text);
  expect(a.log).toEqual(['sync', 'settle']);
  expect(r.file).toEqual({ ...summarise(file.rows), exportedAt: NOW.toISOString(), hasChecksum: true, loose: file.loose, leftOut: 0 });
  expect(r.app).toMatchObject({ name: 'Home', accounts: 1, transactions: 3, latestDate: '2027-01-02' });
  expect(r.later).toBe(countLater(await a.repo.list<Transaction>('transactions'), file.rows.transactions.map((t) => t.date).sort().pop()!));
  expect(r.later).toBeGreaterThan(0);
  expect(r.entered).toBe(0);
  expect(a.disk.files.size).toBe(0);
  await r.copy();
  expect(copiesOf(a)).toEqual(['before-restore-2026-12-23-12-00-00.json']);
  expect(await a.content()).toEqual(before);
  await r.replace();
  expect(await a.content()).toEqual(await contentOf(async (t) => file.rows[t] as Row[]));
  // The copy is what was there: restoring it gives that back.
  const back = await prepareRestore(a.deps, a.disk.files.get(copiesOf(a)[0])!);
  await back.replace();
  expect(await a.content()).toEqual(before);
});

test('syncs again just before it replaces, and lets the own writers finish after it', async () => {
  const a = await app();
  const r = await prepareRestore(a.deps, a.text);
  await r.copy();
  a.log.length = 0;
  await r.replace();
  expect(a.log).toEqual(['sync', 'sync', 'settle']);
  expect((await readOutbox(a.db as never, 1000)).length).toBeGreaterThan(5);
});

test('a deletion from before can no longer be undone', async () => {
  const a = await app();
  const t = await a.add();
  const undo = jest.fn(async () => {});
  await deleteWithUndo([t.id], async () => (await a.services.deleteTransaction(t.id), undo));
  const r = await prepareRestore(a.deps, a.text);
  await r.copy();
  expect(currentUndo()).not.toBeNull();
  await r.replace();
  expect(currentUndo()).toBeNull();
  await takeUndo();
  expect(undo).not.toHaveBeenCalled();
});

test('a budget that does not sync: everything works without', async () => {
  const a = await app();
  a.deps.sync.enabled = false;
  const r = await prepareRestore(a.deps, a.text);
  await r.replace();
  expect(a.deps.sync.syncNow).not.toHaveBeenCalled();
  expect(await a.repo.list('transactions')).toHaveLength(2);
  expect(copiesOf(a)).toHaveLength(1);
});

test.each([
  ['offline', RESTORE_OFFLINE],
  ['error', RESTORE_SYNC_FAILED],
])('a sync that ends %s stops it, at the start and just before the end', async (status, message) => {
  const a = await app();
  const before = await a.content();
  const syncNow = a.deps.sync.syncNow as jest.Mock;
  syncNow.mockResolvedValueOnce({ status });
  await expect(prepareRestore(a.deps, a.text)).rejects.toThrow(message);
  const r = await prepareRestore(a.deps, a.text);
  await r.copy();
  syncNow.mockResolvedValueOnce({ status });
  await expect(r.replace()).rejects.toThrow(message);
  expect(await a.content()).toEqual(before);
  // The same one can go on, with the same copy.
  await r.replace();
  expect(copiesOf(a)).toHaveLength(1);
  expect(await a.repo.list('transactions')).toHaveLength(2);
});

describe('a sync that never answers', () => {
  // Everything is real but the clock, which the test moves on.
  const never = () => new Promise<{ status: string }>(() => {});
  const passing = async (work: Promise<unknown>, ms: number) => {
    let end: unknown = 'waits';
    void work.then(() => (end = 'done'), (e: Error) => (end = e.message));
    for (let i = 0; i < 40; i++) await new Promise((r) => setImmediate(r));
    await jest.advanceTimersByTimeAsync(ms);
    for (let i = 0; i < 40; i++) await new Promise((r) => setImmediate(r));
    return end;
  };
  beforeEach(() => jest.useFakeTimers({ now: NOW, doNotFake: ['setImmediate', 'queueMicrotask', 'nextTick'] }));

  test('at the start: it ends after three minutes', async () => {
    const a = await app();
    a.deps.sync.syncNow = jest.fn(never);
    const preparing = prepareRestore(a.deps, a.text);
    expect(await passing(preparing, 179_000)).toBe('waits');
    expect(await passing(preparing, 1_500)).toBe(RESTORE_SYNC_FAILED);
    expect(a.deps.settle).not.toHaveBeenCalled();
  });

  test.each([1, 2])('just before the replacement, sync %i: nothing was changed, and one that ends late starts nothing', async (nth) => {
    const a = await app();
    const before = await a.content();
    const r = await prepareRestore(a.deps, a.text);
    await r.copy();
    const syncNow = a.deps.sync.syncNow as jest.Mock;
    if (nth === 2) syncNow.mockResolvedValueOnce({ status: 'idle' });
    let answer!: (v: unknown) => void;
    syncNow.mockImplementationOnce(() => new Promise((ok) => (answer = ok)));
    syncNow.mockClear();
    const asked = jest.fn(async () => {});
    const replacing = r.replace(asked);
    expect(await passing(replacing, 99_000)).toBe('waits');
    expect(await passing(replacing, 1_500)).toBe(RESTORE_SYNC_FAILED);
    answer({ status: 'idle' });
    expect(await passing(replacing, 60_000)).toBe(RESTORE_SYNC_FAILED);
    expect(syncNow).toHaveBeenCalledTimes(nth);
    expect(asked).not.toHaveBeenCalled();
    expect(await a.content()).toEqual(before);
    // The same one can go on, with the same copy; or be given up, which deletes it.
    expect(copiesOf(a)).toHaveLength(1);
    await r.replace();
    expect(await a.repo.list('transactions')).toHaveLength(2);
    expect(copiesOf(a)).toHaveLength(1);
  });

  test('just before the replacement, a server that stops answering: the sync ends first, so the words are about the connection, and Try again works at once', async () => {
    const a = await app();
    const r = await prepareRestore(a.deps, a.text);
    await r.copy();
    const syncNow = a.deps.sync.syncNow as jest.Mock;
    // As the sync does at the longest: the login takes 60 s to renew, then a request is silent for 30 s (limitedFetch.ts). With the moment that the run needs around the request.
    syncNow.mockImplementationOnce(() => new Promise((ok) => setTimeout(() => ok({ status: 'offline' }), 90_500)));
    expect(await passing(r.replace(), 91_000)).toBe(RESTORE_OFFLINE);
    expect(await passing(r.replace(), 0)).toBe('done');
  });

  test('given up while it waits: the copy goes, and an answer that comes then starts nothing', async () => {
    const a = await app();
    const r = await prepareRestore(a.deps, a.text);
    let answer!: (v: unknown) => void;
    const syncNow = a.deps.sync.syncNow as jest.Mock;
    syncNow.mockClear();
    syncNow.mockImplementationOnce(() => new Promise((ok) => (answer = ok)));
    const replacing = r.replace();
    expect(await passing(replacing, 0)).toBe('waits');
    await r.cancel();
    expect(copiesOf(a)).toEqual([]);
    answer({ status: 'idle' });
    expect(await passing(replacing, 0)).not.toBe('waits');
    expect(syncNow).toHaveBeenCalledTimes(1);
    expect(await a.repo.list('transactions')).toHaveLength(3);
  });
});

test('it says when the database is asked: after the syncs; given up at that moment, nothing is replaced', async () => {
  const a = await app();
  const first = await prepareRestore(a.deps, a.text);
  a.log.length = 0;
  await expect(first.replace(async () => void (a.log.push('asked'), await first.cancel()))).rejects.toThrow();
  expect(a.log).toEqual(['sync', 'sync', 'asked']);
  expect(copiesOf(a)).toEqual([]);
  expect(await a.repo.list('transactions')).toHaveLength(3);
  const second = await prepareRestore(a.deps, a.text);
  await second.replace(async () => void a.log.push('asked'));
  expect(await a.repo.list('transactions')).toHaveLength(2);
});

test('the copies of restores that are not uploaded yet stay; others go first', async () => {
  const signOut = 'before-sign-out-2026-12-22-10-00-00.json';
  const a = await app({ [signOut]: 'x', 'before-restore-2026-12-01-10-00-00.json': 'x' });
  await (await prepareRestore(a.deps, a.text)).replace();
  const [first] = copiesOf(a);
  expect(copiesOf(a)).toHaveLength(3);
  jest.setSystemTime(new Date(+NOW - 86_400_000 * 40)); // the clock was set back: by its name, the next one is the oldest
  const second = await prepareRestore(a.deps, a.text);
  await second.replace();
  expect(copiesOf(a)).toHaveLength(3);
  expect(copiesOf(a)).toContain(first);
  jest.setSystemTime(new Date(+NOW + 86_400_000));
  await (await prepareRestore(a.deps, a.text)).replace();
  expect(copiesOf(a)).toHaveLength(3);
  expect(copiesOf(a).every((n) => n.startsWith('before-restore-') && !n.includes('12-01'))).toBe(true);
});

test('a sync that throws, too', async () => {
  const a = await app();
  a.deps.sync.syncNow = async () => Promise.reject(new Error('x'));
  await expect(prepareRestore(a.deps, a.text)).rejects.toThrow(RESTORE_SYNC_FAILED);
});

test('a bad file is refused before anything else happens', async () => {
  const a = await app();
  await expect(prepareRestore(a.deps, a.text.replace('Shop', 'Shoq'))).rejects.toThrow(BACKUP_DAMAGED);
  expect(a.log).toEqual([]);
});

test('a change before the copy, after the copy, or by the last sync cancels', async () => {
  const a = await app();
  const first = await prepareRestore(a.deps, a.text);
  await a.add();
  await expect(first.copy()).rejects.toThrow(CHANGED_MEANWHILE);
  expect(a.disk.files.size).toBe(0);

  const second = await prepareRestore(a.deps, a.text);
  await second.copy();
  await a.add();
  await expect(second.replace()).rejects.toThrow(CHANGED_MEANWHILE);

  const third = await prepareRestore(a.deps, a.text);
  await third.copy();
  (a.deps.sync.syncNow as jest.Mock).mockImplementationOnce(async () => (await a.add(), { status: 'idle' }));
  await expect(third.replace()).rejects.toThrow(CHANGED_MEANWHILE);
  expect(await a.repo.list('transactions')).toHaveLength(6);
});

test('giving up deletes the copy that was made for it, and no other', async () => {
  const older = 'before-restore-2026-12-01-10-00-00.json';
  const a = await app({ [older]: 'old' });
  const r = await prepareRestore(a.deps, a.text);
  await r.copy();
  await r.copy(); // makes no second one
  expect(copiesOf(a)).toHaveLength(2);
  await r.cancel();
  expect(copiesOf(a)).toEqual([older]);
  await expect(r.replace()).rejects.toThrow();
  expect(await a.repo.list('transactions')).toHaveLength(3);
  // Also while the copy is still being written, or before the last sync has ended.
  const early = await prepareRestore(a.deps, a.text);
  const copying = early.copy();
  await early.cancel();
  await copying;
  const late = await prepareRestore(a.deps, a.text);
  (a.deps.sync.syncNow as jest.Mock).mockImplementationOnce(async () => (await late.cancel(), { status: 'idle' }));
  await expect(late.replace()).rejects.toThrow();
  expect(copiesOf(a)).toEqual([older]);
  expect(await a.repo.list('transactions')).toHaveLength(3);
  // After a restore it stays.
  const done = await prepareRestore(a.deps, a.text);
  await done.replace();
  await done.cancel();
  expect(copiesOf(a)).toHaveLength(2);
});

test('three copies stay, and older ones go only after the restore', async () => {
  const old = [1, 2, 3].map((d) => `before-restore-2026-12-0${d}-10-00-00.json`);
  const a = await app(Object.fromEntries(old.map((n) => [n, n])));
  const r = await prepareRestore(a.deps, a.text);
  await r.copy();
  expect(copiesOf(a)).toHaveLength(4);
  await r.replace();
  expect(copiesOf(a)).toEqual(['before-restore-2026-12-23-12-00-00.json', old[2], old[1]]);
});

test('a failure at any step on the disk: the budget is unchanged or restored, and a listed copy is good', async () => {
  let done = false;
  for (let n = 1; !done; n++) {
    const a = await app({ 'before-restore-2026-12-01-10-00-00.json': 'old' });
    const before = await a.content();
    const r = await prepareRestore(a.deps, a.text);
    a.disk.failAt(n);
    const failure = await r.replace().then(() => null, (e: Error) => e);
    a.disk.failAt(Infinity);
    done = n > a.disk.steps.length;
    if (failure) {
      expect(failure.message).toBe(COPY_FAILED);
      expect(await a.content()).toEqual(before);
      // Trying again works.
      await r.replace();
    }
    expect(await a.repo.list('transactions')).toHaveLength(2);
    for (const name of copiesOf(a).filter((c) => !c.includes('12-01-10')))
      expect(await contentOf(async (t) => (await readBackup(a.disk.files.get(name)!)).rows[t] as Row[])).toEqual(before);
    expect(a.disk.files.get('before-restore-2026-12-01-10-00-00.json')).toBe('old');
    expect(n).toBeLessThan(20);
  }
});

test('a copy that comes back from the disk with other content is not accepted', async () => {
  const a = await app();
  const read = a.disk.folder.read;
  const damages: ((s: string) => string)[] = [
    (s) => s.slice(0, -100),
    (s) => s.replace('Shop', 'Shoq'),
    () => '',
    () => a.text, // a good backup, but not of this budget as it is now
  ];
  for (const damage of damages) {
    a.disk.folder.read = async (name) => damage(await read(name));
    const r = await prepareRestore(a.deps, a.text);
    await expect(r.replace()).rejects.toThrow(COPY_FAILED);
    expect(a.disk.files.size).toBe(0);
  }
  expect(await a.repo.list('transactions')).toHaveLength(3);
});

test('characters that a file cannot hold do not stop the copy', async () => {
  const a = await app();
  const [p] = await a.repo.list<Payee>('payees');
  await a.repo.upsert<Payee>('payees', { ...p, name: 'half \ud83c' });
  await a.repo.upsert<BudgetSetting>('budget_settings', { id: budgetSettingId(BUDGET, 'x'), key: 'x', value: 'nul \0' });
  // An engine writes half an emoji as it is, and the file system makes a replacement character of it.
  const read = a.disk.folder.read;
  a.disk.folder.read = async (name) => (await read(name)).replace('\\ud83c', '\ufffd');
  const r = await prepareRestore(a.deps, a.text);
  await r.replace();
  expect(copiesOf(a)).toHaveLength(1);
});

test('a failure in the database says nothing of its content, and the copy is used again', async () => {
  const a = await app();
  const before = await a.content();
  const r = await prepareRestore(a.deps, a.text);
  await r.copy();
  const client = (a.db as any).$client;
  const prepare = client.prepare.bind(client);
  client.prepare = (sql: string) => {
    if (sql.startsWith('insert into "transactions"')) throw new Error('disk full: Shop');
    return prepare(sql);
  };
  const e: Error = await r.replace().then(() => null as never, (x) => x);
  expect([e.message, (e as { cause?: unknown }).cause]).toEqual([RESTORE_FAILED, undefined]);
  client.prepare = prepare;
  expect(await a.content()).toEqual(before);
  await r.replace();
  expect(copiesOf(a)).toHaveLength(1);
});

test('a file from another budget gets the ids of this one', async () => {
  const from = await app();
  const b = await emptyBudget(OTHER_BUDGET);
  const r = await prepareRestore({ ...from.deps, db: b.db as never, budgetId: OTHER_BUDGET }, from.text);
  await r.replace();
  const rows = await b.repo.list<Transaction>('transactions');
  expect(rows).toHaveLength(2);
  expect(rows.every((t) => t.budgetId === OTHER_BUDGET)).toBe(true);
  for (const t of ALL_TABLES) expect((await b.repo.list<Row>(t)).length).toBe((await readBackup(from.text)).rows[t].length);
});

test('counts what is due since the backup, and enters it', async () => {
  const a = await app();
  await a.services.createSchedule({ accountId: a.cash.id, amount: -9, rule: { freq: 'week', every: 1 }, startDate: '2026-12-10', remind: false }, '2026-12-10');
  const r = await prepareRestore(a.deps, await exportJson(a.repo, NOW));
  expect(r.entered).toBe(1);
  await r.replace();
  expect((await a.repo.list<Transaction>('transactions')).filter((t) => !t.approved).map((t) => t.date)).toEqual(['2026-12-17']);
});

test('one replace at a time, and only once', async () => {
  const a = await app();
  const r = await prepareRestore(a.deps, a.text);
  await Promise.all([r.replace(), r.replace()]);
  await a.add();
  await expect(r.replace()).rejects.toThrow();
  expect(await a.repo.list('transactions')).toHaveLength(3);
  expect(copiesOf(a)).toHaveLength(1);
});

test('leaving during the sync of a second try stops it, also after the first one failed in the database; the copy stays', async () => {
  const a = await app();
  const before = await a.content();
  const r = await prepareRestore(a.deps, a.text);
  const client = (a.db as any).$client;
  const prepare = client.prepare.bind(client);
  client.prepare = (sql: string) => {
    if (sql.startsWith('insert into "transactions"')) throw new Error('disk full');
    return prepare(sql);
  };
  await expect(r.replace()).rejects.toThrow(RESTORE_FAILED);
  client.prepare = prepare;
  (a.deps.sync.syncNow as jest.Mock).mockImplementationOnce(async () => (await r.cancel(), { status: 'idle' }));
  const onAsk = jest.fn(async () => {});
  await expect(r.replace(onAsk)).rejects.toThrow('This restore is over.');
  expect(onAsk).not.toHaveBeenCalled();
  expect(await a.content()).toEqual(before);
  expect(copiesOf(a)).toHaveLength(1);
});
