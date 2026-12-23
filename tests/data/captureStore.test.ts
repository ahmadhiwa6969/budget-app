// Every message, app, shop and shape in this file is invented. None of them shows how a real payment app writes.
import Database from 'better-sqlite3';
import { getTableConfig } from 'drizzle-orm/sqlite-core';
import { drizzle } from 'drizzle-orm/better-sqlite3';
import { migrate } from 'drizzle-orm/better-sqlite3/migrator';
import { migrate as migrateDevice } from 'drizzle-orm/expo-sqlite/migrator';
import migrations from '../../drizzle/migrations';
import { captureStore } from '../../src/data/captureStore';
import { ALL_TABLES } from '../../src/data/repository';
import { budgetSettings, outbox, settings, tables } from '../../src/data/schema';
import { createServices } from '../../src/data/services';
import { createSqliteRepository, readOutbox, setSetting } from '../../src/data/sqliteRepository';
import { SYNC_ORDER } from '../../src/data/sync/syncEngine';
import type { CaptureApp, CaptureItem, CaptureRule } from '../../src/domain/capture/types';
import type { Category, Payee } from '../../src/domain/types';
import { EXPORT_TABLES, exportJson, exportTransactionsCsv } from '../../src/platform/export';

const CAPTURE_TABLES = ['capture_apps', 'capture_items', 'capture_rules', 'capture_names'];
const FAILED = 'Captured payments could not be read or saved on this phone.';
const DAY = 86_400_000;
const NOW = Date.UTC(2026, 11, 23, 9, 0);
const SECRET = 'Zagros Test Shop took 7,250 IQD ••';

function setup() {
  const client = new Database(':memory:');
  const db = drizzle(client);
  migrate(db, { migrationsFolder: './drizzle' });
  return { client, db, store: captureStore(db) };
}

const app = (over: Partial<CaptureApp> = {}): CaptureApp => ({ pkg: 'test.pay', label: 'Test Pay', iqdAccountId: 'a-iqd', usdAccountId: null, ...over });
const item = (over: Partial<CaptureItem> = {}): CaptureItem => ({
  id: 'i1',
  pkg: 'test.pay',
  postedAt: NOW,
  text: SECRET,
  status: 'waiting',
  reason: null,
  detail: null,
  signedAmount: null,
  currency: null,
  transactionId: null,
  keepBoth: false,
  ...over,
});
const rule = (over: Partial<CaptureRule> = {}): CaptureRule => ({
  id: 'r1',
  pkg: 'test.pay',
  shape: '{name} took {IQD} #',
  action: 'spent',
  amountIndex: 0,
  currency: 'IQD',
  reading: 'plain',
  payeeId: null,
  otherAccountId: null,
  ...over,
});

describe('round trips', () => {
  test('round trip of apps, items, rules and names', async () => {
    const { store } = setup();
    const apps = [app(), app({ pkg: 'a.first.by.name', label: 'دفع تجريبي', iqdAccountId: null, usdAccountId: 'a-usd' })];
    const items = [
      item({ id: 'i1', postedAt: NOW - 1 }),
      item({
        id: 'i2',
        text: null,
        status: 'entered',
        reason: 'failed',
        detail: 'No exchange rate',
        signedAmount: -7250,
        currency: 'IQD',
        transactionId: 't1',
        keepBoth: true,
      }),
    ];
    const rules = [rule(), rule({ id: 'r2', shape: 'moved {USD}', action: 'move_out', amountIndex: 1, currency: 'USD', reading: 'decimals', payeeId: 'p1', otherAccountId: 'a2' })];
    const names = [{ key: 'zagros test shop', payeeId: 'p1' }];
    await store.saveApps(apps);
    for (const i of items) expect(await store.addItem(i)).toBe(true);
    for (const r of rules) await store.saveRule(r);
    for (const n of names) await store.saveName(n);

    expect(await store.apps()).toEqual(apps);
    expect(await store.items()).toEqual(items);
    expect(await store.item('i2')).toEqual(items[1]);
    expect(await store.item('missing')).toBeNull();
    expect(await store.rules()).toEqual(rules);
    expect(await store.names()).toEqual(names);
  });

  test('saveApps replaces all; a refused list leaves the old one', async () => {
    const { store } = setup();
    await store.saveApps([app(), app({ pkg: 'test.other' })]);
    await store.saveApps([app({ pkg: 'test.third' })]);
    expect((await store.apps()).map((a) => a.pkg)).toEqual(['test.third']);
    await expect(store.saveApps([app({ pkg: 'twice' }), app({ pkg: 'twice' })])).rejects.toThrow(FAILED);
    expect((await store.apps()).map((a) => a.pkg)).toEqual(['test.third']);
    await store.saveApps([]);
    expect(await store.apps()).toEqual([]);
  });

  test('items come oldest first, whatever order they were added in', async () => {
    const { store } = setup();
    for (const [id, postedAt] of [['c', 3], ['a', 1], ['b', 2]] as const) await store.addItem(item({ id, postedAt }));
    expect((await store.items()).map((i) => i.id)).toEqual(['a', 'b', 'c']);
  });

  test('updateItem changes only the given fields of that item', async () => {
    const { store } = setup();
    await store.addItem(item());
    await store.addItem(item({ id: 'i2' }));
    await store.updateItem('i1', { status: 'entered', transactionId: 'i1', text: null, detail: undefined });
    await store.updateItem('i2', {});
    await store.updateItem('missing', { text: 'x' });
    expect(await store.items()).toEqual([item({ status: 'entered', transactionId: 'i1', text: null }), item({ id: 'i2' })]);
  });

  test('saveName replaces the payee of a known name', async () => {
    const { store } = setup();
    await store.saveName({ key: 'zagros', payeeId: 'p1' });
    await store.saveName({ key: 'zagros', payeeId: 'p2' });
    expect(await store.names()).toEqual([{ key: 'zagros', payeeId: 'p2' }]);
  });
});

describe('addItem', () => {
  test('addItem keeps the first row', async () => {
    const { store } = setup();
    expect(await store.addItem(item())).toBe(true);
    await store.updateItem('i1', { status: 'done', text: null });
    expect(await store.addItem(item({ text: 'another text', postedAt: 5 }))).toBe(false);
    expect(await store.items()).toEqual([item({ status: 'done', text: null })]);
  });

  test('two overlapping calls add one row, the first', async () => {
    const { db, store } = setup();
    const added = await Promise.all([store.addItem(item()), captureStore(db).addItem(item({ text: 'second' }))]);
    expect(added).toEqual([true, false]);
    expect(await store.items()).toEqual([item()]);
  });

  test('a call during a transaction of the repository waits, and is not rolled back with it', async () => {
    const { db, store } = setup();
    let fail = () => {};
    const tx = createSqliteRepository(db, 'b1').transaction(() => new Promise((_, reject) => (fail = () => reject(new Error('stop')))));
    const adding = store.addItem(item());
    await new Promise((r) => setTimeout(r, 0));
    fail();
    await expect(tx).rejects.toThrow('stop');
    expect(await adding).toBe(true);
    expect(await store.items()).toHaveLength(1);
  });
});

describe('rules', () => {
  test.each([
    ['vowel marks', 'حُوِّل {IQD} إليّ'],
    ['alef maqsura', 'حول {IQD} إلى {name}'],
    ['ya', 'حول {IQD} إلي {name}'],
    ['arrows and guillemets', 'ali » sara → « {name} » ← ‹ {USD} › ⏎ #'],
    ['signs and emoji', '❌ -{IQD} ({IQD}) ✅️ +{?}'],
    ['Kurdish letters', 'ڕەوانەکرا بۆ {name} {IQD}'],
  ])('a shape survives a round trip exactly: %s', async (_, shape) => {
    const { store } = setup();
    await store.saveRule(rule({ shape, payeeId: null, otherAccountId: null }));
    const [saved] = await store.rules();
    expect([...saved.shape].map((c) => c.codePointAt(0))).toEqual([...shape].map((c) => c.codePointAt(0)));
    expect(saved).toEqual(rule({ shape }));
  });

  test('saveRule replaces the rule with the same app and shape, and no other', async () => {
    const { store } = setup();
    await store.saveRule(rule());
    await store.saveRule(rule({ id: 'other-app', pkg: 'test.other' }));
    await store.saveRule(rule({ id: 'r2', action: 'refund', payeeId: 'p1' }));
    const rules = await store.rules();
    expect(rules).toHaveLength(2);
    expect(rules).toEqual(expect.arrayContaining([rule({ id: 'other-app', pkg: 'test.other' }), rule({ id: 'r2', action: 'refund', payeeId: 'p1' })]));
  });

  test('shapes that differ only in a vowel mark, ى/ي, an arrow or case are different rules', async () => {
    const { store } = setup();
    const shapes = ['إليّ {IQD}', 'إلي {IQD}', 'إلى {IQD}', 'a » b', 'a « b', 'A » b'];
    for (const [n, shape] of shapes.entries()) await store.saveRule(rule({ id: `r${n}`, shape }));
    expect((await store.rules()).map((r) => r.shape).sort()).toEqual([...shapes].sort());
  });

  test('saving a rule under its own id with another shape moves it', async () => {
    const { store } = setup();
    await store.saveRule(rule());
    await store.saveRule(rule({ shape: 'paid {IQD}' }));
    expect(await store.rules()).toEqual([rule({ shape: 'paid {IQD}' })]);
  });

  test('deleteRule forgets one rule', async () => {
    const { store } = setup();
    await store.saveRule(rule());
    await store.saveRule(rule({ id: 'r2', shape: 'paid {IQD}' }));
    await store.deleteRule('r1');
    expect((await store.rules()).map((r) => r.id)).toEqual(['r2']);
  });
});

describe('purge', () => {
  /** What is left of one item of this age: the text, null for an erased text, or 'gone'. */
  async function after(ageMs: number, over: Partial<CaptureItem>, decided: string[] = []) {
    const { store } = setup();
    await store.addItem(item({ ...over, postedAt: NOW - ageMs }));
    await store.purge(NOW, new Set(decided));
    const left = await store.item('i1');
    if (left) expect(left).toEqual(item({ ...over, postedAt: NOW - ageMs, text: left.text }));
    return left ? left.text : 'gone';
  }

  test.each(['check', 'waiting'] as const)('a %s item keeps its text for 30 days, then goes', async (status) => {
    expect(await after(0, { status })).toBe(SECRET);
    expect(await after(29 * DAY, { status })).toBe(SECRET);
    expect(await after(30 * DAY, { status })).toBe(SECRET);
    expect(await after(30 * DAY + 1, { status })).toBe('gone');
    expect(await after(31 * DAY, { status })).toBe('gone');
    // "Decided" is about entered items only.
    expect(await after(29 * DAY, { status }, ['i1'])).toBe(SECRET);
  });

  test('an entered item loses its text when decided or after 30 days, and the row stays for 90', async () => {
    const entered = { status: 'entered', transactionId: 'i1', signedAmount: -7250, currency: 'IQD' } as const;
    expect(await after(DAY, entered)).toBe(SECRET);
    expect(await after(DAY, entered, ['someone else'])).toBe(SECRET);
    expect(await after(DAY, entered, ['i1'])).toBeNull();
    expect(await after(30 * DAY, entered)).toBe(SECRET);
    expect(await after(30 * DAY + 1, entered)).toBeNull();
    expect(await after(90 * DAY, entered)).toBeNull();
    expect(await after(90 * DAY + 1, entered)).toBe('gone');
  });

  test.each(['saved', 'done'] as const)('a %s item never keeps a text, and its row stays for 90 days', async (status) => {
    expect(await after(0, { status })).toBeNull();
    expect(await after(90 * DAY, { status, text: null })).toBeNull();
    expect(await after(90 * DAY + 1, { status, text: null })).toBe('gone');
  });

  test('takes more decided and more old items than one statement can name', async () => {
    const { client, store } = setup();
    const insert = client.prepare(
      "insert into capture_items (id, pkg, posted_at, text, status, keep_both) values (?, 'test.pay', ?, 'invented', ?, 0)",
    );
    const decided = new Set<string>();
    client.transaction(() => {
      for (let n = 0; n < 1200; n++) {
        insert.run(`e${n}`, NOW, 'entered');
        insert.run(`c${n}`, NOW - 40 * DAY, 'check');
        decided.add(`e${n}`);
      }
      for (let n = 0; n < 40_000; n++) decided.add(`old${n}`);
    })();
    await store.purge(NOW, decided);
    const left = await store.items();
    expect(left).toHaveLength(1200);
    expect(left.every((i) => i.text === null)).toBe(true);
  });

  test('leaves apps, rules and names alone', async () => {
    const { store } = setup();
    await store.saveApps([app()]);
    await store.saveRule(rule());
    await store.saveName({ key: 'zagros', payeeId: 'p1' });
    await store.purge(NOW + 1000 * DAY, new Set());
    expect([await store.apps(), await store.rules(), await store.names()].map((r) => r.length)).toEqual([1, 1, 1]);
  });
});

describe('times that cannot be right', () => {
  test('a time in the future counts as now, so the text goes after 30 days', async () => {
    const { store } = setup();
    await store.addItem(item({ postedAt: NOW + 100 * DAY, status: 'check' }));
    await store.addItem(item({ id: 'i2', postedAt: NOW, status: 'check' }));
    await store.purge(NOW, new Set());
    expect(await store.items()).toEqual([item({ status: 'check' }), item({ id: 'i2', status: 'check' })]);
    await store.purge(NOW + 30 * DAY, new Set());
    expect((await store.items()).map((i) => i.text)).toEqual([SECRET, SECRET]);
    await store.purge(NOW + 30 * DAY + 1, new Set());
    expect(await store.items()).toEqual([]);
  });

  test.each(["'yesterday'", "x'00ff'", '9e300'])('an unreadable time (%s) counts as now: shown, and kept for 30 days', async (value) => {
    const { client, store } = setup();
    await store.addItem(item({ status: 'check' }));
    client.exec(`update capture_items set posted_at = ${value}`);
    const before = Date.now();
    const shown = await store.item('i1');
    expect(shown).toEqual(item({ status: 'check', postedAt: shown!.postedAt }));
    expect(shown!.postedAt).toBeGreaterThanOrEqual(before);
    expect(shown!.postedAt).toBeLessThanOrEqual(Date.now());
    await store.purge(NOW, new Set());
    expect(await store.items()).toEqual([item({ status: 'check', postedAt: NOW })]);
    await store.purge(NOW + 30 * DAY + 1, new Set());
    expect(await store.items()).toEqual([]);
  });
});

describe('a listener that throws', () => {
  test('never makes a stored write look failed, and the others still run', async () => {
    const { store } = setup();
    const warn = jest.spyOn(console, 'warn').mockImplementation(() => {});
    const seen = jest.fn();
    store.onChange(() => {
      throw new Error(SECRET);
    });
    store.onChange(seen);
    expect(await store.addItem(item())).toBe(true);
    expect(seen).toHaveBeenCalledTimes(1);
    expect(warn.mock.calls).toEqual([['A change listener failed.']]);
    warn.mockRestore();
  });
});

describe('clear and onChange', () => {
  test('clear empties all four tables and notifies', async () => {
    const { client, store } = setup();
    await store.saveApps([app()]);
    await store.addItem(item());
    await store.saveRule(rule());
    await store.saveName({ key: 'zagros', payeeId: 'p1' });
    const seen = jest.fn();
    store.onChange(seen);
    await store.clear();
    expect(seen).toHaveBeenCalledTimes(1);
    for (const t of CAPTURE_TABLES) expect(client.prepare(`select count(*) n from ${t}`).get()).toEqual({ n: 0 });
  });

  test('every write notifies once it is stored; reads and writes that change nothing do not', async () => {
    const { db, store } = setup();
    // One store and one set of listeners per database.
    expect(captureStore(db)).toBe(store);
    const seen = jest.fn();
    const stop = captureStore(db).onChange(seen);
    const calls = async (run: () => Promise<unknown>) => {
      seen.mockClear();
      await run();
      return seen.mock.calls.length;
    };
    expect(await calls(() => store.saveApps([app()]))).toBe(1);
    expect(await calls(() => store.addItem(item()))).toBe(1);
    expect(await calls(() => store.updateItem('i1', { status: 'check' }))).toBe(1);
    expect(await calls(() => store.saveRule(rule()))).toBe(1);
    expect(await calls(() => store.deleteRule('r1'))).toBe(1);
    expect(await calls(() => store.saveName({ key: 'zagros', payeeId: 'p1' }))).toBe(1);
    expect(await calls(() => store.addItem(item()))).toBe(0);
    expect(await calls(() => store.updateItem('missing', { status: 'check' }))).toBe(0);
    expect(await calls(() => store.purge(NOW, new Set()))).toBe(0);
    expect(await calls(() => Promise.all([store.apps(), store.items(), store.item('i1'), store.rules(), store.names()]))).toBe(0);
    expect(await calls(() => store.purge(NOW + 31 * DAY, new Set()))).toBe(1);
    stop();
    expect(await calls(() => store.saveApps([]))).toBe(0);
    expect(captureStore(setup().db)).not.toBe(store);
  });
});

describe('inside a transaction of the repository', () => {
  test('its writes stand or fall with the ledger, and are announced only when told', async () => {
    const { db, store } = setup();
    const repo = createSqliteRepository(db, 'b1');
    const seen = jest.fn();
    store.onChange(seen);
    const payee = { name: 'Zagros', defaultCategoryId: null };
    const run = (fails: boolean) =>
      repo.transaction(async (tx) => {
        await tx.upsert<Payee>('payees', payee);
        expect(await store.inTransaction.addItem(item())).toBe(true);
        expect(await store.inTransaction.addItem(item())).toBe(false);
        await store.inTransaction.updateItem('i1', { status: 'check' });
        await store.inTransaction.saveRule(rule());
        await store.inTransaction.saveName({ key: 'zagros', payeeId: 'p1' });
        expect(await store.inTransaction.item('i1')).toEqual(item({ status: 'check' }));
        if (fails) throw new Error('stop');
      });
    await expect(run(true)).rejects.toThrow('stop');
    expect([await repo.list('payees'), await store.items(), await store.rules(), await store.names()]).toEqual([[], [], [], []]);
    await run(false);
    expect([await repo.list('payees'), await store.items(), await store.rules(), await store.names()].map((r) => r.length)).toEqual([1, 1, 1, 1]);
    expect(seen).not.toHaveBeenCalled();
    store.announce();
    store.announce();
    expect(seen).toHaveBeenCalledTimes(1);
  });

  test('attempt undoes only what failed', async () => {
    const { db, store } = setup();
    const repo = createSqliteRepository(db, 'b1');
    await repo.transaction(async (tx) => {
      const add = (name: string) => tx.upsert<Payee>('payees', { name, defaultCategoryId: null });
      await add('before');
      const failed = store.inTransaction.attempt(async () => {
        await add('undone');
        throw new Error('stop');
      });
      await expect(failed).rejects.toThrow('stop');
      expect(await store.inTransaction.attempt(async () => (await add('kept'), 5))).toBe(5);
    });
    expect((await repo.list<{ name: string }>('payees')).map((p) => p.name)).toEqual(['before', 'kept']);
    expect(await readOutbox(db, 10)).toHaveLength(2);
  });

  test('askAgain sets the unknown messages of one app back to waiting, and nothing else', async () => {
    const { db, store } = setup();
    const all: [string, Partial<CaptureItem>][] = [
      ['message', { reason: 'new_message' }],
      ['name', { reason: 'new_name' }],
      ['amount', { reason: 'amount' }],
      ['failed', { reason: 'failed', detail: 'x' }],
      ['other-app', { reason: 'new_message', pkg: 'test.other' }],
      ['entered', { reason: 'new_message', status: 'entered' }],
    ];
    for (const [id, over] of all) await store.addItem(item({ id, status: 'check', ...over }));
    await createSqliteRepository(db, 'b1').transaction(() => store.inTransaction.askAgain('test.pay'));
    const waiting = (await store.items()).filter((i) => i.status === 'waiting');
    expect(waiting.map((i) => i.id)).toEqual(['message', 'name']);
  });
});

describe('damaged and unknown values', () => {
  test('apps, rules and names: the bad row is left out, the others load', async () => {
    const { client, store } = setup();
    await store.saveApps([app(), app({ pkg: 'bad' }), app({ pkg: 'last' })]);
    client.exec("update capture_apps set label = x'00ff' where pkg = 'bad'");
    expect((await store.apps()).map((a) => a.pkg)).toEqual(['test.pay', 'last']);

    const damage: [string, string][] = [
      ['action', "'paid_by_robot'"],
      ['action', "'constructor'"],
      ['currency', "'XYZ'"],
      ['reading', "'roman'"],
      ['amount_index', "'first'"],
      ['amount_index', '-1'],
      ['payee_id', "x'00ff'"],
    ];
    for (const [n] of damage.entries()) await store.saveRule(rule({ id: `bad${n}`, shape: `bad ${n}` }));
    await store.saveRule(rule());
    for (const [n, [column, value]] of damage.entries()) client.exec(`update capture_rules set ${column} = ${value} where id = 'bad${n}'`);
    expect(await store.rules()).toEqual([rule()]);
    // Their wording is still known, so that a message with it asks.
    expect(await store.damagedRules()).toEqual(damage.map((_, n) => ({ pkg: 'test.pay', shape: `bad ${n}` })));
    client.exec("update capture_rules set shape = x'00ff' where id = 'bad0'; update capture_rules set pkg = x'00ff' where id = 'bad1'");
    expect((await store.damagedRules()).slice(0, 2)).toEqual([{ pkg: 'test.pay', shape: null }, { pkg: null, shape: 'bad 1' }]);
    // Teaching the wording again replaces the damaged rule.
    await store.saveRule(rule({ id: 'new', shape: 'bad 2' }));
    expect((await store.damagedRules()).map((r) => r.shape)).not.toContain('bad 2');

    await store.saveName({ key: 'bad', payeeId: 'p' });
    await store.saveName({ key: 'zagros', payeeId: 'p1' });
    client.exec("update capture_names set payee_id = x'00ff' where key = 'bad'");
    expect(await store.names()).toEqual([{ key: 'zagros', payeeId: 'p1' }]);
  });

  test('an item with an unknown value is still shown, and never as a payment to decide twice', async () => {
    const { client, store } = setup();
    for (const [n, id] of ['ok', 'reason', 'amount', 'status', 'status-entered', 'status-empty', 'time'].entries())
      await store.addItem(item({ id, postedAt: NOW + n, status: 'check', reason: 'amount', signedAmount: -5, currency: 'IQD' }));
    client.exec(`
      update capture_items set reason = 'from a later version' where id = 'reason';
      update capture_items set signed_amount = 'lots', currency = 'XYZ', keep_both = 'maybe' where id = 'amount';
      update capture_items set status = 'odd' where id like 'status%';
      update capture_items set transaction_id = 't1' where id = 'status-entered';
      update capture_items set text = null where id = 'status-empty';
      update capture_items set posted_at = 'yesterday' where id = 'time';
    `);
    const base = { status: 'check', reason: 'amount', signedAmount: -5, currency: 'IQD' } as const;
    expect(await store.items()).toEqual([
      item({ ...base, id: 'ok' }),
      item({ ...base, id: 'reason', postedAt: NOW + 1, reason: null }),
      item({ ...base, id: 'amount', postedAt: NOW + 2, signedAmount: null, currency: null }),
      item({ ...base, id: 'status', postedAt: NOW + 3 }),
      item({ ...base, id: 'status-entered', postedAt: NOW + 4, status: 'entered', transactionId: 't1' }),
      item({ ...base, id: 'status-empty', postedAt: NOW + 5, status: 'done', text: null }),
      item({ ...base, id: 'time', postedAt: expect.any(Number) as unknown as number }),
    ]);
  });

  test('purge works past damaged rows', async () => {
    const { client, store } = setup();
    for (const id of ['time', 'status', 'old']) await store.addItem(item({ id, postedAt: NOW - 31 * DAY }));
    await store.addItem(item({ id: 'new', status: 'check' }));
    client.exec("update capture_items set posted_at = 'yesterday' where id = 'time'; update capture_items set status = 'odd' where id = 'status'");
    await store.purge(NOW, new Set());
    expect(client.prepare('select id from capture_items order by id').all()).toEqual([{ id: 'new' }, { id: 'time' }]);
  });
});

describe('message text stays on the phone', () => {
  test('capture tables are local only', async () => {
    for (const t of CAPTURE_TABLES) {
      expect(ALL_TABLES).not.toContain(t);
      expect(SYNC_ORDER).not.toContain(t);
      expect(EXPORT_TABLES).not.toContain(t);
      expect(Object.keys(tables)).not.toContain(t);
    }
    // Nor under another key.
    for (const t of Object.values(tables)) expect(CAPTURE_TABLES).not.toContain(getTableConfig(t).name);

    const { client, db, store } = setup();
    const repo = createSqliteRepository(db, 'b1');
    const changed = jest.fn();
    repo.onChange(changed);
    await store.saveApps([app({ label: SECRET })]);
    await store.addItem(item({ detail: SECRET }));
    await store.updateItem('i1', { status: 'check', reason: 'new_message' });
    await store.saveRule(rule({ shape: SECRET }));
    await store.saveName({ key: SECRET, payeeId: 'p1' });
    await store.purge(NOW, new Set());

    expect(await readOutbox(db, 10)).toEqual([]);
    expect(changed).not.toHaveBeenCalled();
    expect(await exportJson(repo)).not.toContain('Zagros');
    expect(await exportTransactionsCsv(repo)).not.toContain('Zagros');
    // Only the four capture tables hold any of it.
    const names = client.prepare("select name from sqlite_master where type = 'table'").all() as { name: string }[];
    const holding = names.filter(({ name }) => JSON.stringify(client.prepare(`select * from "${name}"`).all()).includes('Zagros'));
    expect(holding.map((t) => t.name).sort()).toEqual([...CAPTURE_TABLES].sort());
  });

  test('a failure is a fixed phrase without the text, the query or a cause, and nothing is logged', async () => {
    const logs = (['log', 'info', 'warn', 'error', 'debug'] as const).map((m) => jest.spyOn(console, m).mockImplementation(() => {}));
    try {
      const { client, store } = setup();
      for (const t of CAPTURE_TABLES) client.exec(`drop table ${t}`);
      const calls: (() => Promise<unknown>)[] = [
        () => store.apps(),
        () => store.saveApps([app({ label: SECRET })]),
        () => store.items(),
        () => store.item(SECRET),
        () => store.addItem(item()),
        () => store.updateItem('i1', { text: SECRET }),
        () => store.rules(),
        () => store.saveRule(rule({ shape: SECRET })),
        () => store.deleteRule(SECRET),
        () => store.names(),
        () => store.saveName({ key: SECRET, payeeId: 'p1' }),
        () => store.purge(NOW, new Set([SECRET])),
        () => store.clear(),
      ];
      for (const call of calls) {
        const e = await call().then(
          () => null,
          (thrown: unknown) => thrown,
        );
        expect(e).toBeInstanceOf(Error);
        expect((e as Error).message).toBe(FAILED);
        expect((e as Error).cause).toBeUndefined();
        const shown = Object.getOwnPropertyNames(e).map((k) => String((e as any)[k])).join('\n');
        expect(shown).not.toContain('Zagros');
        expect(shown).not.toContain('capture_');
      }
      for (const log of logs) expect(log).not.toHaveBeenCalled();
    } finally {
      for (const log of logs) log.mockRestore();
    }
  });
});

describe('migration 0003', () => {
  const upTo = (n: number) => ({ journal: { ...migrations.journal, entries: migrations.journal.entries.slice(0, n) }, migrations: migrations.migrations });
  const migrateTo = (db: ReturnType<typeof drizzle>, n: number) => migrateDevice(db as any, upTo(n) as any);

  test('a phone with data gets four empty tables, and nothing it had changes', async () => {
    const client = new Database(':memory:');
    const db = drizzle(client);
    await migrateTo(db, 3);
    const repo = createSqliteRepository(db, 'b1');
    const svc = createServices(repo, () => 1000);
    await svc.seedBudget('Home', ['Groceries']);
    const cash = await svc.createAccount({ name: 'Cash', type: 'cash', currency: 'IQD', startingBalance: 100_000 });
    const card = await svc.createAccount({ name: 'Card', type: 'card', currency: 'IQD', startingBalance: 0 });
    const categoryId = (await repo.list<Category>('categories')).find((c) => c.name === 'Groceries')!.id;
    await svc.addTransaction({ accountId: cash.id, date: '2026-12-01', amount: -5000, categoryId, payeeName: 'Shop', name: 'مذكرة' });
    await svc.addTransfer({ fromAccountId: cash.id, toAccountId: card.id, amount: 1000, date: '2026-12-02' });
    await svc.createSchedule({ accountId: cash.id, categoryId, amount: -2000, rule: { freq: 'month', every: 1 }, startDate: '2027-01-05', remind: false }, '2026-12-09');
    await setSetting(db, 'k', 'v');

    type Named = { name: string; sql: string | null };
    const objects = () => client.prepare("select name, sql from sqlite_master where name not like 'sqlite_%' order by name").all() as Named[];
    const contents = (names: string[]) => Object.fromEntries(names.map((n) => [n, client.prepare(`select * from "${n}"`).all()]));
    const appTables = [...Object.values(tables), settings, outbox].map((t) => getTableConfig(t).name);
    expect(appTables).toContain(getTableConfig(budgetSettings).name);
    const [objectsBefore, rowsBefore] = [objects(), contents(appTables)];
    expect(rowsBefore.transactions.length).toBeGreaterThan(3);
    expect(rowsBefore.outbox.length).toBeGreaterThan(3);

    await migrateTo(db, 4);
    expect(contents(appTables)).toEqual(rowsBefore);
    const added = objects().filter((o) => !objectsBefore.some((b) => b.name === o.name));
    expect(objects().filter((o) => !added.includes(o) && !added.some((a) => a.name === o.name))).toEqual(objectsBefore);
    expect(added.filter((o) => o.sql?.startsWith('CREATE TABLE')).map((o) => o.name).sort()).toEqual([...CAPTURE_TABLES].sort());
    expect(added.every((o) => o.name.startsWith('capture_'))).toBe(true);
    expect(contents(CAPTURE_TABLES)).toEqual({ capture_apps: [], capture_items: [], capture_rules: [], capture_names: [] });

    // Opening the app again changes nothing, and both halves work.
    const store = captureStore(db);
    await store.addItem(item());
    await migrateTo(db, 4);
    expect(await store.items()).toEqual([item()]);
    expect(await svc.addTransaction({ accountId: cash.id, date: '2026-12-03', amount: -1, categoryId })).toBeTruthy();
  });

  test('its SQL only creates', () => {
    expect(migrations.journal.entries.map((e) => e.tag)[3]).toBe('0003_capture');
    const statements = (migrations.migrations as Record<string, string>).m0003.split('--> statement-breakpoint').map((s) => s.trim());
    for (const s of statements) expect(s).toMatch(/^CREATE (TABLE|(UNIQUE )?INDEX) `capture_/);
    expect(statements.filter((s) => s.startsWith('CREATE TABLE'))).toHaveLength(4);
    expect(migrations.journal.entries[3].when).toBeGreaterThan(migrations.journal.entries[2].when);
  });
});
