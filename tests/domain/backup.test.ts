/**
 * @jest-environment node
 */
import { getTableColumns } from 'drizzle-orm';
import { ALL_TABLES, type TableName } from '../../src/data/repository';
import { tables } from '../../src/data/schema';
import { applyRemote, type Db } from '../../src/data/sqliteRepository';
import { mergeRow } from '../../src/data/sync/merge';
import {
  BACKUP_DAMAGED, BACKUP_SHAPES, BACKUP_TOO_BIG, BACKUP_TOO_NEW, type Backup, BackupError, countLater, MAX_BACKUP_BYTES, NOT_A_BACKUP,
  readBackup, remapBackup, summarise,
} from '../../src/domain/backup';
import { iqdValue } from '../../src/domain/balances';
import { BILL_DISMISSED_PREFIX, budgetSettingId } from '../../src/domain/budgetSettings';
import { checksumOf } from '../../src/domain/checksum';
import { suggestMapping } from '../../src/domain/importPlan';
import { parseMoneyLover } from '../../src/domain/moneyLover';
import { FAVOURITE_PREFIX, parseFavourites } from '../../src/domain/favourites';
import { parseReceipts, RECEIPT_PREFIX } from '../../src/domain/receipts';
import { pacer } from '../../src/domain/pacer';
import type { Account, Budget, Category, Transaction } from '../../src/domain/types';
import { EXPORT_TABLES, exportJson } from '../../src/platform/export';
import { BUDGET, emptyBudget, type FullBudget, fullBudget, type Json, NOW, OTHER_BUDGET, shown } from '../support/fullBudget';

let full: FullBudget;
let text: string;
beforeAll(async () => {
  full = await fullBudget();
  text = await exportJson(full.repo, NOW);
}, 60_000);

const NONE = { noAccount: 0, noCategory: 0, noPayee: 0, noGroup: 0, noOtherSide: 0, wrongSplit: 0 };
const UUID = /[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/g;
const MISSING = '01900000-0000-7000-8000-00000000dead';

/** The export after `change`, without its checksum, which would hide what the other checks find. */
const changed = (change: (f: Json) => void) => {
  const f: Json = JSON.parse(text);
  delete f.checksum;
  change(f);
  return JSON.stringify(f);
};
const messageOf = async (file: string) => {
  try {
    await readBackup(file);
    return 'accepted';
  } catch (e) {
    expect(e).toBeInstanceOf(BackupError);
    return (e as Error).message;
  }
};
const tx = (f: Json, is: (t: Transaction) => boolean) => f.transactions.find((t) => is(t as Transaction))!;
const accountOf = (f: Json, name: string) => f.accounts.find((a) => a.name === name)!.id;
const inAccount = (f: Json, name: string, kind: Transaction['kind']) => tx(f, (t) => t.accountId === accountOf(f, name) && t.kind === kind);

describe('the budget of these tests', () => {
  test('uses every table and every column', () => {
    const f: Json = JSON.parse(text);
    for (const t of ALL_TABLES)
      for (const c of Object.keys(getTableColumns(tables[t])))
        // Nothing in the app sets the icon of an account.
        if (`${t}.${c}` !== 'accounts.icon') expect([t, c, f[t].some((r) => r[c] !== null && r[c] !== undefined)]).toEqual([t, c, true]);
    const values = (t: TableName, c: string) => new Set(f[t].map((r) => r[c]));
    expect(values('transactions', 'kind')).toEqual(new Set(['normal', 'transfer', 'adjustment', 'revaluation', 'split']));
    expect(values('transactions', 'cleared')).toEqual(new Set(['uncleared', 'cleared', 'reconciled']));
    expect(f.transactions.some((t) => t.name === 'Balance adjustment before import')).toBe(true);
  });
});

describe('round trip', () => {
  test('the present export of a budget that uses everything gives equal rows', async () => {
    const backup = await readBackup(text);
    expect(backup.exportedAt).toBe(NOW.toISOString());
    expect(backup.loose).toEqual(NONE);
    expect(Object.keys(backup.rows).sort()).toEqual([...EXPORT_TABLES].sort());
    for (const t of EXPORT_TABLES) expect(backup.rows[t]).toEqual(await full.repo.list(t));
    expect(backup.budget).toEqual(backup.rows.budgets[0]);
  });

  test('a budget that was only just set up', async () => {
    const { repo } = await emptyBudget();
    expect((await readBackup(await exportJson(repo))).loose).toEqual(NONE);
  });

  test('a byte order mark in front is no damage', async () => {
    expect(await messageOf('\uFEFF' + text)).toBe('accepted');
  });
});

describe('the checksum', () => {
  /** The export after `change`, with the checksum it had. */
  const altered = (change: (f: Json) => void) => {
    const f: Json = JSON.parse(text);
    change(f);
    return JSON.stringify(f);
  };
  /** Every object of `v` with its keys the other way round. */
  const reversed = (v: any): any =>
    Array.isArray(v) ? v.map(reversed) : v && typeof v === 'object' ? Object.fromEntries(Object.entries(v).reverse().map(([k, x]) => [k, reversed(x)])) : v;

  test('is in the export, and the backup says so', async () => {
    expect(JSON.parse(text).checksum).toMatch(/^[0-9a-f]{8}$/);
    expect((await readBackup(text)).hasChecksum).toBe(true);
  });

  test('a file of an older app has none: it is accepted, and the backup says so', async () => {
    const { hasChecksum, ...rest } = await readBackup(changed(() => {}));
    expect(hasChecksum).toBe(false);
    expect({ ...rest, hasChecksum: true }).toEqual(await readBackup(text));
  });

  test('an editor may change the white space, the order of the names and how a character is written', async () => {
    const f = JSON.parse(text);
    const files = [
      JSON.stringify(f), JSON.stringify(f, null, '\t'), text.replace(/\n/g, '\r\n') + '\r\n', JSON.stringify(reversed(f)),
      text.replace(/[^\0-~]/g, (c) => `\\u${c.charCodeAt(0).toString(16).padStart(4, '0')}`),
    ];
    expect(new Set([text, ...files]).size).toBe(files.length + 1);
    for (const file of files) expect(await readBackup(file)).toEqual(await readBackup(text));
  });

  // None of these can be seen without it.
  const silent: [string, (f: Json) => void][] = [
    ['a payment that is missing', (f) => { f.transactions.splice(f.transactions.indexOf(inAccount(f, 'Cash', 'normal')), 1); }],
    ['the last row of a table that is missing', (f) => { f.rates.pop(); }],
    ['a table that lost all rows', (f) => { f.transfer_shortcuts = []; }],
    ['a table that is missing', (f) => { delete (f as any).scheduled_transactions; }],
    ['another name', (f) => { f.payees[0].name += ' '; }],
    ['another date', (f) => { inAccount(f, 'Cash', 'normal').date = '2026-01-01'; }],
    ['another assigned amount', (f) => { f.assignments[0].amountIqd += 1; }],
    ['another yes or no', (f) => { inAccount(f, 'Cash', 'normal').approved = !inAccount(f, 'Cash', 'normal').approved; }],
    ['a memo that says null', (f) => { tx(f, (t) => t.name === null).name = 'null'; }],
    ['an empty memo for none', (f) => { tx(f, (t) => t.name === null).name = ''; }],
    ['a value under another name', (f) => { const t = tx(f, (x) => x.name !== null && x.flag === null); t.flag = t.name; t.name = null; }],
    ['another target', (f) => { f.categories.find((c) => c.target)!.target.amount += 1; }],
    ['two names swapped', (f) => { const [a, b] = f.payees; [a.name, b.name] = [b.name, a.name]; }],
    ['two rows swapped', (f) => { f.payees.push(f.payees.shift()!); }],
    ['another export date', (f) => { f.exportedAt = '2026-12-01T00:00:00.000Z' as any; }],
    ['another budget name', (f) => { f.budget.name = f.budgets[0].name = 'Work'; }],
  ];
  test.each(silent)('notices %s', async (_n, change) => {
    expect(await messageOf(changed(change))).toBe('accepted');
    expect(await messageOf(altered(change))).toBe(BACKUP_DAMAGED);
  });

  test.each([['another', '00000000'], ['none', null], ['a number', 5], ['an empty one', '']])('%s in its place is damage', async (_n, value) => {
    expect(await messageOf(altered((f) => { (f as any).checksum = value; }))).toBe(BACKUP_DAMAGED);
  });

  test('a newer file is called that, whatever its checksum', async () => {
    expect(await messageOf(altered((f) => { f.payees[0].phone = '1'; }))).toBe(BACKUP_TOO_NEW);
  });

  test('names with every kind of character pass, also once a file has turned half an emoji into a replacement character', async () => {
    const b = await emptyBudget();
    const names = ['خبز 🍞 \ufefb', 'a\u0000\u0007\u2028"\\/', 'half \ud83c', '\udf5e half', 'a\udf5eb', '\ufffd', '🍞\ud83c🍞'];
    const { payees } = JSON.parse(text);
    const list = async (t: TableName) => (t === 'payees' ? names.map((name, i) => ({ ...payees[0], id: `${payees[0].id.slice(0, -1)}${i}`, name, defaultCategoryId: null })) : b.repo.list(t));
    const file = await exportJson({ ...b.repo, list } as typeof b.repo);
    expect(await messageOf(file)).toBe('accepted');
    // An engine that writes the half as it is, not as an escape: the file then holds a replacement character.
    const raw = file.replace(/\\u(d[89a-f][0-9a-f]{2})/g, (_m, hex) => String.fromCharCode(parseInt(hex, 16)));
    const saved = Buffer.from(raw, 'utf8').toString('utf8');
    expect(saved).not.toBe(raw);
    expect(await messageOf(saved)).toBe('accepted');
    expect(await messageOf(file.replace('🍞 ', '🍟 '))).toBe(BACKUP_DAMAGED);
  });

  test('a value that is not there counts for nothing, as in the file', async () => {
    const file = { payees: [{ name: 'x', icon: undefined }] };
    expect(await checksumOf(file, pacer())).toBe(await checksumOf(JSON.parse(JSON.stringify(file)), pacer()));
  });

  test('is the same in every version of the app', async () => {
    // Backups made with it exist: when this fails, the way it is made must go back, not the value here.
    const file = { version: 1, exportedAt: NOW.toISOString(), budget: null, payees: [{ name: 'خبز 🍞', sort: -5, big: 1310500000000, hidden: false, target: { amount: 1.5 }, icon: null }] };
    expect(await checksumOf(file, pacer())).toBe('cd78f212');
    // The value of the Android and the web build of the first version. What Babel makes of the code must not change it.
    const halves = { payees: [{ name: 'a\udf5eb' }, { name: 'x\ud83c' }, { name: '\ud83c\ud83c\udf5e\udf5e y\ufffd' }] };
    expect(await checksumOf(halves, pacer())).toBe('ce390ff0');
  });
});

describe('an export with two budgets', () => {
  // Setting up writes the budget, then remembers its id. When the second step fails and is tried again, there are two rows. The
  // app goes on with the one it remembered; every other row belongs to that one, and nothing reads the other again.
  const twice = async () => {
    const b = await emptyBudget();
    const stray = { ...(await b.repo.list<Budget>('budgets'))[0], id: OTHER_BUDGET, budgetId: OTHER_BUDGET, name: 'First try' };
    (b.db as any).insert(tables.budgets).values(stray).run();
    const list = b.repo.list.bind(b.repo);
    // The first try comes first, as it does in a phone's database.
    const repo = { ...b.repo, list: async (t: TableName, w?: any) => (t === 'budgets' ? (await list<Budget>(t, w)).sort((x) => (x.id === stray.id ? -1 : 1)) : list(t, w)) } as typeof b.repo;
    expect((await repo.list('budgets'))[0]).toEqual(stray);
    return { repo, stray };
  };

  test('names the one that the app uses', async () => {
    const f = JSON.parse(await exportJson((await twice()).repo));
    expect(f.budget).toMatchObject({ id: BUDGET, name: 'Home' });
    expect(f.budgets).toHaveLength(2);
  });

  test('one that was not set up any further still names its only budget', async () => {
    const { repo } = await emptyBudget();
    const list = async (t: TableName) => (t === 'budgets' ? repo.list(t) : []);
    expect(JSON.parse(await exportJson({ ...repo, list } as typeof repo)).budget).toMatchObject({ id: BUDGET, name: 'Home' });
  });

  test('is read as the budget that the app uses, without the other', async () => {
    const { repo, stray } = await twice();
    const file = await exportJson(repo);
    // An app without a checksum took the first row for the budget.
    const older = JSON.stringify({ ...JSON.parse(file), budget: stray, checksum: undefined });
    for (const f of [file, older]) {
      const { budget, rows, loose } = await readBackup(f);
      expect(budget).toMatchObject({ id: BUDGET, name: 'Home' });
      expect(rows.budgets).toEqual([budget]);
      expect(loose).toEqual(NONE);
    }
  });

  test('the summary of the app names the right one too', async () => {
    const { repo } = await twice();
    const inApp = Object.fromEntries(await Promise.all(EXPORT_TABLES.map(async (t) => [t, await repo.list(t)])));
    expect(summarise(inApp as any)).toEqual(summarise((await readBackup(await exportJson(repo))).rows));
    expect(summarise(inApp as any).name).toBe('Home');
  });
});

describe('files that are something else', () => {
  test.each([
    ['nothing', ''], ['text', 'Date,Account\r\n'], ['a number', '5'], ['null', 'null'], ['a list', '[{"version":1}]'], ['an empty object', '{}'],
    ['a package file', '{"name":"x","version":"1.0.0"}'], ['another format with a version', '{"version":1,"items":[]}'],
    ['inherited names only', '{"__proto__":{"version":1,"exportedAt":"2026-12-23T00:00:00.000Z"}}'],
  ])('%s', async (_n, file) => expect(await messageOf(file)).toBe(NOT_A_BACKUP));

  test('a backup that was cut off, or has something behind it, is damaged', async () => {
    for (const file of [text.slice(0, 60), text.slice(0, text.length / 2), text.slice(0, -1), text + '}', text + text])
      expect(await messageOf(file)).toBe(BACKUP_DAMAGED);
  });

  test('a file over 50 MB is not read', async () => {
    expect(await messageOf(' '.repeat(MAX_BACKUP_BYTES + 1))).toBe(BACKUP_TOO_BIG);
  });

  test('an error carries nothing of the file', async () => {
    const e: any = await readBackup('{"version": 1, "exportedAt": "x", secret-name').catch((x) => x);
    expect(e.message).toBe(BACKUP_DAMAGED);
    expect(e.cause).toBeUndefined();
  });
});

describe('files of a newer app', () => {
  test.each<[string, (f: Json) => void]>([
    ['a later version', (f) => { f.version = 2; }],
    ['an unknown table', (f) => { (f as any).attachments = []; }],
    ['an unknown column', (f) => { f.payees[2].phone = null; }],
    ['an unknown column of the budget', (f) => { f.budget.colour = 1; f.budgets[0].colour = 1; }],
    ['an unknown part of a target', (f) => { f.categories.find((c) => c.target)!.target.pause = true; }],
    ['an unknown part of a rule', (f) => { f.scheduled_transactions[0].rule.day = 1; }],
    ['an unknown column behind a value it does not know', (f) => { f.accounts[0].type = 'crypto'; f.rates[0].bank = 'x'; }],
    ['a table named like a built-in', (f) => { (f as any).constructor = []; }],
  ])('%s', async (_n, change) => expect(await messageOf(changed(change))).toBe(BACKUP_TOO_NEW));

  test('__proto__ as a table or a column', async () => {
    expect(await messageOf(text.replace('{', '{"__proto__": [],'))).toBe(BACKUP_TOO_NEW);
    expect(await messageOf(text.replace('"baseCurrency"', '"__proto__": {"name":"x"}, "baseCurrency"'))).toBe(BACKUP_TOO_NEW);
  });
});

const HUGE = Number.MAX_SAFE_INTEGER + 1;
const damages: [string, (f: Json) => void][] = [
  // The file
  ['version as text', (f) => { f.version = '1' as any; }],
  ['version 0', (f) => { f.version = 0 as any; }],
  ['an export date that does not exist', (f) => { (f as any).exportedAt = '2026-02-30T10:00:00.000Z'; }],
  ['a table that is no list', (f) => { (f as any).payees = {}; }],
  ['a table that is missing', (f) => { delete (f as any).accounts; }],
  ['a row that is no object', (f) => { (f.payees as any)[1] = null; }],
  ['a row that is a list', (f) => { (f.payees as any)[1] = []; }],
  ['no budget', (f) => { (f as any).budget = null; }],
  ['a budget that is not the one in its table', (f) => { f.budget.name = 'Work'; }],
  ['a second budget, with a row of its own', (f) => { f.budgets.push({ ...f.budgets[0], id: MISSING, budgetId: MISSING }); f.payees[0].budgetId = MISSING; }],
  ['only the row of a second budget', (f) => { Object.assign(f.budgets[0], { id: MISSING, budgetId: MISSING }); f.budget = f.budgets[0]; }],
  ['a second budget row of the same budget', (f) => { f.budgets.push({ ...f.budgets[0], id: MISSING }); }],
  ['a row of another budget', (f) => { f.payees[0].budgetId = OTHER_BUDGET; }],
  ['a deleted row', (f) => { f.payees[0].deleted = true; }],
  // Ids
  ['an id twice', (f) => { f.payees[1].id = f.payees[0].id; }],
  ['an id twice, once in capitals', (f) => { f.payees[1].id = f.payees[0].id.toUpperCase(); }],
  ['an id that is no uuid', (f) => { f.payees[0].id = 'p1'; }],
  ['an id with a line end', (f) => { f.payees[0].id += '\n'; }],
  ['a reference that is no uuid', (f) => { f.payees[0].defaultCategoryId = 'x'; }],
  ['a reference that is missing', (f) => { f.categories[0].groupId = null; }],
  // Columns
  ['a column that is missing without a default', (f) => { for (const a of f.accounts) delete a.name; }],
  ['a column that is missing in one row', (f) => { delete f.accounts[1].closed; }],
  ['a column that is missing in the first row', (f) => { delete f.accounts[0].closed; }],
  ['a number as text', (f) => { f.accounts[0].sort = '1'; }],
  ['a yes or no as a number', (f) => { f.accounts[0].closed = 0; }],
  ['a name that is a number', (f) => { f.accounts[0].name = 5; }],
  ['an unknown account type', (f) => { f.accounts[0].type = 'crypto'; }],
  ['an inherited name as a value', (f) => { f.accounts[0].currency = 'constructor'; }],
  ['a sort that the server cannot hold', (f) => { f.accounts[0].sort = 2 ** 31; }],
  ['a change date without a time zone', (f) => { f.accounts[0].updatedAt = '2026-12-01T10:00:00.000'; }],
  ['a change date that does not exist', (f) => { f.accounts[0].updatedAt = '2026-11-31T10:00:00.000Z'; }],
  // Categories
  ['no Ready to Assign', (f) => { f.categories.find((c) => c.systemKey === 'rta')!.systemKey = null; }],
  ['a target without an amount', (f) => { f.categories.find((c) => c.target)!.target = { type: 'monthly' }; }],
  ['a target below nothing', (f) => { f.categories.find((c) => c.target)!.target.amount = -1; }],
  ['a target by a month before the year 1000', (f) => { f.categories.find((c) => c.target?.type === 'by_date')!.target.date = '0027-12'; }],
  ['a target on an eighth weekday', (f) => { f.categories.find((c) => c.target?.type === 'weekly')!.target.weekday = 7; }],
  ['a target by a thirteenth month', (f) => { f.categories.find((c) => c.target?.type === 'by_date')!.target.date = '2027-13'; }],
  ['a monthly target with a weekday', (f) => { f.categories.find((c) => c.target?.type === 'monthly')!.target.weekday = 1; }],
  ['a target as text', (f) => { f.categories[0].target = '{"type":"monthly","amount":1}'; }],
  // Transactions
  ['a day that does not exist', (f) => { f.transactions[0].date = '2026-02-29'; }],
  ['a 29 February of 1900', (f) => { f.transactions[0].date = '1900-02-29'; }],
  ['a day in another form', (f) => { f.transactions[0].date = '2026-2-28'; }],
  ['a time that does not exist', (f) => { f.transactions[0].time = '24:00'; }],
  ['an amount with a fraction', (f) => { f.transactions[0].amount = 1.5; }],
  ['an amount that is too large to be exact', (f) => { f.transactions[0].amount = f.transactions[0].amountIqd = HUGE; }],
  ['an amount that is missing', (f) => { f.transactions[0].amount = null; }],
  ['amounts that are too large together', (f) => {
    for (const t of f.transactions.filter((x) => x.kind === 'normal' && x.rateMilli === 1000).slice(0, 2)) t.amount = t.amountIqd = Number.MAX_SAFE_INTEGER;
  }],
  ['parts of splits that are too large together', (f) => { for (const p of f.subtransactions.slice(0, 2)) p.amount = Number.MAX_SAFE_INTEGER; }],
  ['assignments that are too large together', (f) => { for (const a of f.assignments.slice(0, 2)) a.amountIqd = Number.MAX_SAFE_INTEGER; }],
  ['a dinar amount with another dinar value', (f) => { inAccount(f, 'Cash', 'normal').amount -= 1; }],
  ['a dinar amount with a rate', (f) => { inAccount(f, 'Cash', 'normal').rateMilli = 1001; }],
  ['a dollar amount with another dinar value', (f) => { inAccount(f, 'Dollars', 'normal').amountIqd += 1; }],
  ['a dollar amount with another rate', (f) => { inAccount(f, 'Dollars', 'normal').rateMilli *= 2; }],
  ['a dollar split with another dinar value', (f) => { inAccount(f, 'Dollars', 'split').amountIqd += 1; }],
  ['a dollar adjustment with quite another dinar value', (f) => { inAccount(f, 'Dollars', 'adjustment').amountIqd *= 10; }],
  ['a dollar starting balance that is a cent off, in a budget that was restored into another one', (f) => {
    const t = tx(f, (x) => x.accountId === accountOf(f, 'Dollars') && x.name === 'Starting balance');
    t.id = t.id.slice(0, 14) + '5' + t.id.slice(15);
    t.amount += 1;
  }],
  ['a dollar adjustment that is a cent off, named like that of an import but without its kind of id', (f) => {
    Object.assign(tx(f, (x) => x.accountId === accountOf(f, 'Dollars') && x.name === 'Starting balance'), { name: 'Balance adjustment before import', amount: 1 });
  }],
  ['a dollar starting balance that is a cent off', (f) => { tx(f, (t) => t.accountId === accountOf(f, 'Dollars') && t.name === 'Starting balance').amount += 1; }],
  ['a dollar transfer in the direction that its dinars are not', (f) => { inAccount(f, 'Dollars', 'transfer').amount *= -1; }],
  ['a dollar transfer with another rate', (f) => { inAccount(f, 'Dollars', 'transfer').rateMilli *= 2; }],
  ['a rate below zero', (f) => { inAccount(f, 'Dollars', 'revaluation').rateMilli = -1; }],
  ['a revaluation with an amount', (f) => { tx(f, (t) => t.kind === 'revaluation').amount = 1; }],
  ['a revaluation of dinars', (f) => { tx(f, (t) => t.kind === 'revaluation').accountId = accountOf(f, 'Cash'); }],
  ['a revaluation of a debt', (f) => {
    const usd = f.accounts.find((a) => a.name === 'Dollars')!;
    f.accounts.push({ ...usd, id: MISSING, type: 'liability' });
    tx(f, (t) => t.kind === 'revaluation').accountId = MISSING;
  }],
  ['a payment with the other side of a transfer', (f) => { inAccount(f, 'Cash', 'normal').transferPeerId = f.transactions[0].id; }],
  ['a payment with the account of a transfer', (f) => { inAccount(f, 'Cash', 'normal').transferAccountId = f.accounts[0].id; }],
  ['a transfer without its other side', (f) => { inAccount(f, 'Cash', 'transfer').transferPeerId = null; }],
  ['a transfer without its other account', (f) => { inAccount(f, 'Cash', 'transfer').transferAccountId = null; }],
  ['a transfer that is its own other side', (f) => { const t = inAccount(f, 'Cash', 'transfer'); t.transferPeerId = t.id; }],
  ['a transfer into its own account', (f) => { const t = inAccount(f, 'Cash', 'transfer'); t.transferAccountId = t.accountId; }],
  ['a transfer of nothing', (f) => { const t = inAccount(f, 'Cash', 'transfer'); t.amount = t.amountIqd = 0; }],
  ['a category on a transfer between own accounts', (f) => { tx(f, (t) => t.kind === 'transfer' && t.transferAccountId === accountOf(f, 'بطاقة')).categoryId = f.categories[0].id; }],
  ['a category on the "I owe" side', (f) => { inAccount(f, 'Ali', 'transfer').categoryId = f.categories[0].id; }],
  ['a category on a split', (f) => { inAccount(f, 'Dollars', 'split').categoryId = f.categories[0].id; }],
  // Schedules
  ['a schedule that repeats every 0 months', (f) => { f.scheduled_transactions[0].rule.every = 0; }],
  ['a schedule that repeats every 100 months', (f) => { f.scheduled_transactions[0].rule.every = 100; }],
  ['a schedule of nothing', (f) => { f.scheduled_transactions[0].amount = 0; }],
  ['a schedule with another next date', (f) => { f.scheduled_transactions.find((s) => s.nextDate)!.nextDate = '2027-01-01'; }],
  ['a running schedule that has finished', (f) => { f.scheduled_transactions.find((s) => s.nextDate)!.nextDate = null; }],
  ['a schedule on another day than it began', (f) => { f.scheduled_transactions[0].anchorDay = 3; }],
  ['a schedule on another day than it began, all counted out', (f) => { f.scheduled_transactions.find((s) => !s.nextDate)!.anchorDay = 30; }],
  ['a schedule that ends before it begins', (f) => { f.scheduled_transactions.find((s) => !s.nextDate)!.endDate = '2026-01-01'; }],
  ['a category on a scheduled transfer between own accounts', (f) => { f.scheduled_transactions.find((s) => s.transferAccountId)!.transferAccountId = accountOf(f, 'بطاقة'); }],
  ['a schedule for no times', (f) => { f.scheduled_transactions.find((s) => s.maxCount)!.maxCount = 0; }],
  ['a schedule counted beyond the end of time', (f) => { f.scheduled_transactions.find((s) => s.nextDate && !s.maxCount)!.enteredCount = 2 ** 31 - 1; }],
  ['a schedule that ends with the last year there is', (f) => { Object.assign(f.scheduled_transactions[0], { startDate: '2026-01-30', anchorDay: 30, endDate: '9999-12-30' }); }],
  ['a scheduled transfer of money coming in', (f) => { f.scheduled_transactions.find((s) => s.transferAccountId)!.amount = 5; }],
  ['a scheduled transfer into its own account', (f) => { const s = f.scheduled_transactions.find((x) => x.transferAccountId)!; s.transferAccountId = s.accountId; }],
  ['a scheduled transfer into another currency', (f) => { f.scheduled_transactions.find((s) => s.transferAccountId)!.transferAccountId = accountOf(f, 'Dollars'); }],
  ['a scheduled transfer with a payee', (f) => { f.scheduled_transactions.find((s) => s.transferAccountId)!.payeeId = f.payees[0].id; }],
  // The rest
  ['two assignments for one category and month', (f) => { f.assignments.push({ ...f.assignments[0], id: MISSING }); }],
  ['a month that does not exist', (f) => { f.assignments[0].month = '2026-00'; }],
  ['a month before the year 1000', (f) => { f.assignments[0].month = '0026-12'; }],
  ['a change date before the year 1000', (f) => { f.payees[0].updatedAt = '0026-12-01T10:00:00.000Z'; }],
  ['a shortcut into its own account', (f) => { f.transfer_shortcuts[0].toAccountId = f.transfer_shortcuts[0].fromAccountId; }],
  ['a shortcut of less than nothing', (f) => { f.transfer_shortcuts[0].amount = -5; }],
  ['a rate for dinars', (f) => { f.rates[0].currency = 'IQD'; }],
  ['a rate of zero', (f) => { f.rates[0].rateMilli = 0; }],
  ['a live rate that was cleared', (f) => { f.rates.find((r) => r.source === 'live')!.cleared = true; }],
  ['a rate of no day', (f) => { f.rates[0].effectiveAt = 'yesterday'; }],
  ['a setting under another key', (f) => { f.budget_settings[0].key += 'x'; }],
  ['a favourite that cannot be read', (f) => { f.budget_settings.find((s) => s.key.startsWith(FAVOURITE_PREFIX))!.value = '{"v":1'; }],
  ['a favourite without an account', (f) => { const s = f.budget_settings.find((x) => x.key.startsWith(FAVOURITE_PREFIX))!; s.value = JSON.stringify({ ...JSON.parse(s.value), accountId: 'x' }); }],
  ['a favourite with a payee that is no id', (f) => { const s = f.budget_settings.find((x) => x.key.startsWith(FAVOURITE_PREFIX))!; s.value = JSON.stringify({ ...JSON.parse(s.value), payeeId: 'x' }); }],
  ['a favourite with a category that is no id', (f) => { const s = f.budget_settings.find((x) => x.key.startsWith(FAVOURITE_PREFIX))!; s.value = JSON.stringify({ ...JSON.parse(s.value), categoryId: 'x' }); }],
  ['a dismissed bill with another answer', (f) => { f.budget_settings.find((s) => s.key.startsWith(BILL_DISMISSED_PREFIX))!.value = 'l'; }],
];

describe('damaged files', () => {
  test.each(damages)('%s', async (_n, change) => {
    const file = changed(change);
    expect(file).not.toBe(changed(() => {})); // the case found what it damages
    expect(await messageOf(file)).toBe(BACKUP_DAMAGED);
  });
});

describe('files of an older app', () => {
  test('from before schedules and settings', async () => {
    const file = changed((f) => {
      delete (f as any).scheduled_transactions;
      delete (f as any).budget_settings;
      for (const t of f.transactions) delete t.scheduleId;
    });
    const { rows } = await readBackup(file);
    expect([rows.scheduled_transactions, rows.budget_settings]).toEqual([[], []]);
    expect(rows.transactions).toEqual((await full.repo.list<Transaction>('transactions')).map((t) => ({ ...t, scheduleId: null })));
  });

  test('a column that no row has gets the default of the schema', async () => {
    const { rows } = await readBackup(changed((f) => { for (const a of f.accounts) { delete a.closed; delete a.sort; } }));
    expect(rows.accounts).toEqual((await full.repo.list<Account>('accounts')).map((a) => ({ ...a, closed: false, sort: 0 })));
  });
});

describe('budgets that the app allows although rows do not fit together', () => {
  type Device = Awaited<ReturnType<typeof emptyBudget>>;
  /** What a sync does, row by row: the later change wins. */
  const sync = async (a: Device, b: Device) => {
    for (const [from, to] of [[a, b], [b, a]])
      for (const t of ALL_TABLES) {
        const rows = (from.db as any).select().from(tables[t]).all();
        await applyRemote(to.db as unknown as Db, t, rows, { accept: (l, r) => mergeRow(l as any, r as any) === 'take_remote' });
      }
  };
  /** Two devices with the same budget: an account with money, a split, a transfer. */
  const devices = async () => {
    const a = await emptyBudget();
    const cash = await a.services.createAccount({ name: 'Cash', type: 'cash', currency: 'IQD', startingBalance: 1_000 });
    const card = await a.services.createAccount({ name: 'Card', type: 'card', currency: 'IQD', startingBalance: 0 });
    const spare = await a.services.createAccount({ name: 'Spare', type: 'card', currency: 'IQD', startingBalance: 0 });
    const [food, fuel, rent] = [await a.cat('Groceries'), await a.cat('Fuel'), await a.cat('Rent')];
    const parts = [{ categoryId: food, amount: -60 }, { categoryId: fuel, amount: -40 }];
    const split = await a.services.addTransaction({ accountId: cash.id, date: '2026-12-01', amount: -100, splits: parts });
    const [out, into] = await a.services.addTransfer({ fromAccountId: cash.id, toAccountId: card.id, amount: 10, date: '2026-12-01' });
    const b = await emptyBudget();
    // The second device starts from the first one's rows only.
    for (const t of ALL_TABLES) (b.db as any).delete(tables[t]).run();
    await sync(a, b);
    const wait = () => new Promise((r) => setTimeout(r, 5));
    const looseOf = async (d: Device) => (await readBackup(await exportJson(d.repo))).loose;
    return { a, b, cash, card, spare, food, fuel, rent, parts, split, out, into, wait, looseOf };
  };

  test('one device: what is left of a deleted account in shortcuts, favourites and schedules is no reason to ask', async () => {
    const f: Json = JSON.parse(text);
    const live = new Set(f.accounts.map((a) => a.id));
    expect(f.transfer_shortcuts.some((s) => !live.has(s.fromAccountId))).toBe(true);
    expect(f.scheduled_transactions.some((s) => !live.has(s.accountId))).toBe(true);
    expect(parseFavourites(f.budget_settings as any).some((x) => !live.has(x.accountId))).toBe(true);
    expect(f.transactions.some((t) => t.scheduleId && !f.scheduled_transactions.some((s) => s.id === t.scheduleId))).toBe(true);
    expect((await readBackup(text)).loose).toEqual(NONE);
  });

  test('a payment into an account that the other device deleted', async () => {
    const { a, b, spare, food, looseOf } = await devices();
    await a.services.deleteAccount(spare.id);
    await b.services.addTransaction({ accountId: spare.id, date: '2026-12-02', amount: -5, categoryId: food });
    await sync(a, b);
    expect(await looseOf(a)).toEqual({ ...NONE, noAccount: 1 });
  });

  test('a payment and an assignment in a category that the other device deleted', async () => {
    const { a, b, cash, fuel, rent, looseOf } = await devices();
    await a.services.deleteCategory(rent, fuel);
    await b.services.addTransaction({ accountId: cash.id, date: '2026-12-02', amount: -5, categoryId: rent });
    await b.services.assign(rent, '2026-12', 5);
    await sync(a, b);
    expect(await looseOf(a)).toEqual({ ...NONE, noCategory: 2 });
  });

  test('a category in a group that the other device deleted', async () => {
    const { a, b, looseOf } = await devices();
    const group = await a.services.createGroup('New');
    await sync(a, b);
    await a.services.deleteGroup(group.id);
    await b.services.createCategory({ groupId: group.id, name: 'In it' });
    await sync(a, b);
    expect(await looseOf(a)).toEqual({ ...NONE, noGroup: 1 });
  });

  test('a transfer that one device deleted while the other marked one side', async () => {
    const { a, b, out, wait, looseOf } = await devices();
    await a.services.deleteTransaction(out.id);
    await wait();
    await b.services.updateTransaction(out.id, { cleared: 'cleared' });
    await sync(a, b);
    expect(await looseOf(b)).toEqual({ ...NONE, noOtherSide: 1 });
  });

  test('a transfer that one device changed while the other marked one side', async () => {
    const { a, b, out, cash, card, wait, looseOf } = await devices();
    await a.services.updateTransfer(out.id, { fromAccountId: cash.id, toAccountId: card.id, amount: 25, date: '2026-12-01' });
    await wait();
    await b.services.updateTransaction(out.id, { cleared: 'cleared' });
    await sync(a, b);
    expect(await looseOf(b)).toEqual({ ...NONE, noOtherSide: 2 });
  });

  test('a split that both devices changed', async () => {
    const { a, b, split, parts, looseOf } = await devices();
    await a.services.replaceSplits(split.id, { amount: -100, splits: parts });
    await b.services.replaceSplits(split.id, { amount: -100, splits: parts });
    await sync(a, b);
    expect(await looseOf(a)).toEqual({ ...NONE, wrongSplit: 1 });
  });

  test('parts of a split that is gone are left alone, as in the app', async () => {
    const { a, b, split, parts, wait, looseOf } = await devices();
    await b.services.replaceSplits(split.id, { amount: -100, splits: parts });
    await wait();
    await a.services.deleteTransaction(split.id);
    await sync(a, b);
    expect((await a.repo.list('subtransactions')).length).toBe(2);
    expect(await looseOf(a)).toEqual(NONE);
  });

  const plainTransfer = (f: Json) => tx(f, (t) => t.kind === 'transfer' && t.accountId === accountOf(f, 'Cash') && t.transferAccountId === accountOf(f, 'بطاقة') && t.amount < 0);
  const otherSide = (f: Json) => tx(f, (t) => t.id === plainTransfer(f).transferPeerId);
  test.each<[string, (f: Json) => void, object]>([
    ['other side on another day', (f) => { otherSide(f).date = '2026-12-30'; }, { noOtherSide: 2 }],
    ['other side in another account', (f) => { otherSide(f).accountId = accountOf(f, 'Old'); }, { noOtherSide: 2 }],
    ['other side from another account', (f) => { otherSide(f).transferAccountId = accountOf(f, 'Old'); }, { noOtherSide: 2 }],
    ['other side of a third row', (f) => { otherSide(f).transferPeerId = tx(f, (t) => t.kind === 'normal').id; }, { noOtherSide: 2 }],
    ['both sides taking money out', (f) => { const o = otherSide(f); o.amount *= -1; o.amountIqd *= -1; }, { noOtherSide: 2 }],
    ['a split with another dinar value in a part', (f) => { f.subtransactions.find((p) => p.transactionId === inAccount(f, 'Dollars', 'split').id)!.amountIqd += 1; }, { wrongSplit: 1 }],
    ['a split with another amount in a part', (f) => { f.subtransactions.find((p) => p.transactionId === inAccount(f, 'Dollars', 'split').id)!.amount += 1; }, { wrongSplit: 1 }],
    ['a split without parts', (f) => { const { id } = inAccount(f, 'Dollars', 'split'); f.subtransactions = f.subtransactions.filter((p) => p.transactionId !== id); }, { wrongSplit: 1 }],
    ['a part in a category that is gone', (f) => { f.subtransactions[0].categoryId = MISSING; }, { noCategory: 1 }],
  ])('is counted: %s', async (_n, change, counts) => expect((await readBackup(changed(change))).loose).toEqual({ ...NONE, ...counts }));

  test('the balance adjustment of an import, whose dinars are the sum of rounded rows', async () => {
    const { repo, services, loadRates } = await emptyBudget();
    await services.setManualRate('USD', 1_480_500);
    await loadRates();
    const usd = await services.createAccount({ name: 'Dollars', type: 'cash', currency: 'USD', startingBalance: 5_00 });
    const line = (i: number) => `${i};"0${i}/12/2026";"Food";"-0.01";"USD";"";"Dollars";""`;
    const csv = ['"Id";"Date";"Category";"Amount";"Currency";"Note";"Wallet";"With"', line(1), line(2), line(3)].join('\n');
    const file = parseMoneyLover(csv);
    await services.runImport(file, suggestMapping(file, [usd], await repo.list<Category>('categories')));
    const { rows, loose } = await readBackup(await exportJson(repo));
    // 3 cents are 44 dinars, three times 1 cent is 45.
    expect(rows.transactions).toContainEqual(expect.objectContaining({ kind: 'adjustment', amount: 3, amountIqd: 45 }));
    expect(loose).toEqual(NONE);
  });

  test('a payee that has not arrived yet', async () => {
    const { a, cash, looseOf } = await devices();
    const t = await a.services.addTransaction({ accountId: cash.id, date: '2026-12-02', amount: -5, payeeName: 'New' });
    await a.repo.softDelete('payees', t.payeeId!);
    expect(await looseOf(a)).toEqual({ ...NONE, noPayee: 1, noCategory: 0 });
  });

  test('a budget set up on two devices, or only half, has other system categories than one of each', async () => {
    const { repo } = await emptyBudget();
    const categories = await repo.list<Category>('categories');
    const { id: _i, ...rta } = categories.find((c) => c.systemKey === 'rta')!;
    await repo.upsert<Category>('categories', rta);
    await repo.softDelete('categories', categories.find((c) => c.systemKey === 'bank_fees')!.id);
    expect((await readBackup(await exportJson(repo))).loose).toEqual(NONE);
  });

  test('characters that the server refuses in a name are taken out', async () => {
    const { rows } = await readBackup(changed((f) => { f.payees[0].name = 'a\u0000b\ud83c'; f.payees[1].name = 'خبز 🍞'; }));
    expect(rows.payees.slice(0, 2).map((p) => p.name)).toEqual(['ab\ufffd', 'خبز 🍞']);
  });

  test.each(['0026-01-05', '2000-02-29', '2028-02-29', '9999-12-31'])('%s, as an import can bring it', async (date) => {
    expect(await messageOf(changed((f) => { inAccount(f, 'Cash', 'normal').date = date; }))).toBe('accepted');
  });

  test('a plan to pay off a debt with a payment that is worth less than half a dinar', async () => {
    const { repo, services, cat } = await emptyBudget();
    // As PayoffSheet stores it: 0.01 lira are 0.41 dinars.
    const rate = { id: MISSING, budgetId: BUDGET, updatedAt: NOW.toISOString(), deleted: false, currency: 'TRY', rateMilli: 41_000, source: 'manual', effectiveAt: NOW.toISOString(), cleared: false } as const;
    const amount = iqdValue(1, 'TRY', [rate])!;
    expect(amount).toBe(0);
    const food = await cat('Groceries');
    await services.updateCategory(food, { target: { type: 'monthly', amount } });
    const { rows } = await readBackup(await exportJson(repo));
    expect(rows.categories.find((c) => c.id === food)!.target).toEqual({ type: 'monthly', amount: 0 });
  });

  test('−0 is read as 0', async () => {
    const { rows } = await readBackup(text.replace(/"sort": 0,/, '"sort": -0,'));
    expect(rows.accounts.some((a) => Object.is(a.sort, -0))).toBe(false);
    expect(rows.accounts[0].sort).toBe(0);
  });

  test('a setting of a kind that this version does not know stays as it is', async () => {
    const key = 'theme:x';
    const file = changed((f) => { f.budget_settings.push({ ...f.budget_settings[0], id: budgetSettingId(BUDGET, key), key, value: '?' }); });
    expect((await readBackup(file)).rows.budget_settings).toContainEqual(expect.objectContaining({ key, value: '?' }));
  });
});

describe('settings with characters that the server refuses', () => {
  const file = (settings: [key: string, value: string][]) =>
    changed((f) => { for (const [key, value] of settings) f.budget_settings.push({ ...f.budget_settings[0], id: budgetSettingId(BUDGET, key), key, value }); });
  const added = async (key: string, value: string) => {
    const { rows, leftOut } = await readBackup(file([[key, value]]));
    return { leftOut, row: rows.budget_settings.find((s) => s.id === budgetSettingId(BUDGET, key)) };
  };
  const bill = `${BILL_DISMISSED_PREFIX}month|IQD|n:`;

  test('without any, none is left out', async () => {
    expect((await readBackup(text)).leftOut).toBe(0);
  });

  test('a key that keeps its id is cleaned', async () => {
    expect(await added(`${bill}half \ud83c`, '1')).toEqual({ leftOut: 0, row: expect.objectContaining({ key: `${bill}half \ufffd` }) });
    expect(await added(`${bill}خبز 🍞`, '1')).toEqual({ leftOut: 0, row: expect.objectContaining({ key: `${bill}خبز 🍞` }) });
  });

  test('a key that its id would no longer belong to is left out, and counted', async () => {
    expect(await added(`${bill}a\u0000b`, '1')).toEqual({ leftOut: 1, row: undefined });
    const backup = await readBackup(file([[`${bill}a\u0000b`, '1'], ['theme:x', '?']]));
    expect((await remapBackup(backup, BUDGET)).leftOut).toBe(1);
    expect((await remapBackup(backup, OTHER_BUDGET)).leftOut).toBe(2);
  });

  test('a favourite stays one that can be read', async () => {
    const { value } = JSON.parse(text).budget_settings.find((s: any) => s.key.startsWith(FAVOURITE_PREFIX));
    const key = `${FAVOURITE_PREFIX}${MISSING}`;
    const nameOf = (row: any) => parseFavourites([row])[0].name;
    // Written as escapes, these are ordinary letters to the server.
    const escaped = JSON.stringify({ ...JSON.parse(value), name: 'a\u0000b \ud83c' });
    expect(await added(key, escaped)).toEqual({ leftOut: 0, row: expect.objectContaining({ value: escaped }) });
    const raw = await added(key, JSON.stringify({ ...JSON.parse(value), name: 'half X' }).replace('X', '\ud83c'));
    expect(raw.leftOut).toBe(0);
    expect(nameOf(raw.row)).toBe('half \ufffd');
  });

  test('a value of an unknown kind is cleaned, or left out where a character would be lost', async () => {
    expect(await added('theme:x', 'half \ud83c')).toEqual({ leftOut: 0, row: expect.objectContaining({ value: 'half \ufffd' }) });
    expect(await added('theme:x', 'a\u0000b')).toEqual({ leftOut: 1, row: undefined });
  });
});

describe('summary', () => {
  test('is the same for the file and for the app, and shows the money of the Accounts screen', async () => {
    const { rows } = await readBackup(text);
    const inApp = Object.fromEntries(await Promise.all(EXPORT_TABLES.map(async (t) => [t, await full.repo.list(t)])));
    const s = summarise(rows);
    expect(s).toEqual(summarise(inApp as any));
    expect(s).toMatchObject({ name: 'Home', accounts: rows.accounts.length, missingRate: false });
    expect(s.transactions).toBe(shown(rows.transactions).length);
    expect(s.latestDate).toBe(shown(rows.transactions).map((t) => t.date).sort().at(-1));
    // Ready to Assign and Rate change are not categories to the owner.
    expect(s.categories).toBe(rows.categories.length - 2);
  });

  test('money on hand counts closed accounts, not debts, and says when a rate is missing', async () => {
    const { repo, services } = await emptyBudget();
    const add = (name: string, type: Account['type'], currency: Account['currency'], startingBalance: number) =>
      services.createAccount({ name, type, currency, startingBalance });
    await add('Cash', 'cash', 'IQD', 1_000);
    await services.closeAccount((await add('Old', 'cash', 'IQD', 500)).id);
    await add('Ali', 'liability', 'IQD', 9_000);
    const usd = await add('Dollars', 'cash', 'USD', 0);
    const summaryNow = async () => summarise((await readBackup(await exportJson(repo))).rows);
    expect(await summaryNow()).toMatchObject({ total: 1_500, missingRate: true });
    await services.setManualRate('USD', 1_500_000);
    await services.addTransaction({ accountId: usd.id, date: '2026-12-01', amount: 2_00, rateMilli: 1_000_000 });
    expect(await summaryNow()).toMatchObject({ total: 4_500, missingRate: false });
  });

  test('an empty budget has no latest date', async () => {
    const { repo } = await emptyBudget();
    expect(summarise((await readBackup(await exportJson(repo))).rows)).toMatchObject({ transactions: 0, latestDate: null, total: 0 });
  });

  test('counts what the app has after the last date of the file', async () => {
    const { rows } = await readBackup(text);
    const { latestDate } = summarise(rows);
    const like = shown(rows.transactions)[0];
    const later = { ...like, date: '2099-01-01' };
    expect(countLater(rows.transactions, latestDate)).toBe(0);
    expect(countLater([...rows.transactions, later, later, { ...later, kind: 'revaluation' }], latestDate)).toBe(2);
    expect(countLater([like], null)).toBe(1);
  });
});

describe('a file of another budget', () => {
  const idsIn = (b: Backup) => new Set(JSON.stringify(b.rows).match(UUID));

  test('its own budget keeps every id', async () => {
    const backup = await readBackup(text);
    expect(await remapBackup(backup, BUDGET)).toEqual({ backup, leftOut: 0 });
  });

  test('gets new ids everywhere, always the same ones', async () => {
    const backup = await readBackup(text);
    const { backup: moved, leftOut } = await remapBackup(backup, OTHER_BUDGET);
    expect(leftOut).toBe(0);
    const favouriteKeys = new Set(backup.rows.budget_settings.flatMap((s) => (s.key.startsWith(FAVOURITE_PREFIX) ? s.key.match(UUID)! : [])));
    expect([...idsIn(backup)].filter((id) => idsIn(moved).has(id)).sort()).toEqual([...favouriteKeys].sort());
    expect(moved.budget).toEqual({ ...backup.budget, id: OTHER_BUDGET, budgetId: OTHER_BUDGET });
    expect((await remapBackup(backup, OTHER_BUDGET)).backup).toEqual(moved);
    expect(backup).toEqual(await readBackup(text)); // the one read is not changed

    // The same budget: the file it would be exported as is a good one, with the same summary.
    const file = { version: 1, exportedAt: moved.exportedAt, budget: moved.budget, ...moved.rows };
    expect(await readBackup(JSON.stringify({ ...file, checksum: await checksumOf(file, pacer()) }))).toEqual(moved);
    expect(summarise(moved.rows)).toEqual(summarise(backup.rows));
    const names = (b: Backup) => parseFavourites(b.rows.budget_settings).map((f) => [f.name, b.rows.payees.find((p) => p.id === f.payeeId)?.name, b.rows.categories.find((c) => c.id === f.categoryId)?.name, b.rows.accounts.find((a) => a.id === f.accountId)?.name]);
    expect(names(moved)).toEqual(names(backup));
    expect(names(moved)).toContainEqual(['خبز', 'Hiwa Market', 'Groceries', 'Cash']);
    const bills = moved.rows.budget_settings.map((s) => s.key).filter((k) => k.startsWith(BILL_DISMISSED_PREFIX)).sort();
    const id = (t: 'payees' | 'categories', name: string) => moved.rows[t].find((r) => r.name === name)!.id;
    expect(bills).toEqual([`month|IQD|p:${id('payees', 'Hiwa Market')}`, 'week|USD|n:غداء | مع علي', `year|IQD|c:${id('categories', 'Fuel')}`].map((k) => BILL_DISMISSED_PREFIX + k));
  });

  test('a photo stays on its payment, under a new id: its picture is in the old budget, which the new one can not read', async () => {
    const backup = await readBackup(text);
    const { backup: moved } = await remapBackup(backup, OTHER_BUDGET);
    const [[old], [photo]] = [parseReceipts(backup.rows.budget_settings), parseReceipts(moved.rows.budget_settings)];
    expect(photo).toEqual({ ...old, id: photo.id, transactionId: moved.rows.transactions[backup.rows.transactions.findIndex((t) => t.id === old.transactionId)].id });
    expect(photo.id).not.toBe(old.id);
    expect(photo.transactionId).not.toBe(old.transactionId);
  });

  test.each<[string, object | string]>([
    ['a size in words', { size: 'big' }],
    ['a width with a fraction', { width: 1066.67 }],
    ['a payment that is no id', { transactionId: 'x' }],
    ['no time', { addedAt: '2026' }],
    ['a removal at no time', { removedAt: '2026' }],
    ['no JSON', '{"v":1'],
    ['a value of nothing', 'null'],
  ])('a photo with %s does not spoil the backup: it is left out and counted', async (_, change) => {
    const good = await readBackup(text);
    const file = changed((f) => {
      const s = f.budget_settings.find((x) => x.key.startsWith(RECEIPT_PREFIX))!;
      s.value = typeof change === 'string' ? change : JSON.stringify({ ...JSON.parse(s.value), ...change });
    });
    for (const to of [BUDGET, OTHER_BUDGET]) {
      const { backup, leftOut } = await remapBackup(await readBackup(file), to);
      expect(leftOut).toBe(1);
      expect(backup.rows.budget_settings).toHaveLength(good.rows.budget_settings.length - 1);
      expect(backup.rows.transactions).toHaveLength(good.rows.transactions.length);
    }
  });

  test.each<[string, (s: Json[string]) => void]>([
    ['key is no id', (s) => Object.assign(s, { key: `${RECEIPT_PREFIX}x`, id: budgetSettingId(BUDGET, `${RECEIPT_PREFIX}x`) })],
    ['row has the id of another key', (s) => void (s.key = `${s.key.slice(0, -1)}9`)],
  ])('so is a photo whose %s', async (_, change) => {
    const file = changed((f) => change(f.budget_settings.find((x) => x.key.startsWith(RECEIPT_PREFIX))!));
    expect((await readBackup(file)).leftOut).toBe(1);
  });

  test('a photo of a newer version is no damage, but is left out of another budget', async () => {
    const file = changed((f) => { f.budget_settings.find((x) => x.key.startsWith(RECEIPT_PREFIX))!.value = '{"v":2}'; });
    expect((await remapBackup(await readBackup(file), OTHER_BUDGET)).leftOut).toBe(1);
  });

  test('settings that may hold ids of an unknown kind are left out', async () => {
    const setting = (f: Json, key: string, value: string) => f.budget_settings.push({ ...f.budget_settings[0], id: budgetSettingId(BUDGET, key), key, value });
    const file = changed((f) => {
      setting(f, 'theme:x', '?');
      setting(f, `${BILL_DISMISSED_PREFIX}month|IQD|x:${MISSING}`, '1');
      setting(f, `${BILL_DISMISSED_PREFIX}month|IQD|p:not-an-id`, '1');
      setting(f, `${FAVOURITE_PREFIX}${MISSING}`, JSON.stringify({ v: 2, account: MISSING }));
    });
    const backup = await readBackup(file);
    const { backup: moved, leftOut } = await remapBackup(backup, OTHER_BUDGET);
    expect(leftOut).toBe(4);
    expect(moved.rows.budget_settings).toHaveLength(backup.rows.budget_settings.length - 4);
  });
});

describe('the schema', () => {
  // A new table or column fails here until it is described in BACKUP_SHAPES, where it says whether it holds an id.
  test('every table and column is described, with the default of the schema', () => {
    expect(Object.keys(BACKUP_SHAPES).sort()).toEqual([...ALL_TABLES].sort());
    for (const t of ALL_TABLES) {
      const columns = getTableColumns(tables[t]);
      expect([t, Object.keys(BACKUP_SHAPES[t]).sort()]).toEqual([t, Object.keys(columns).sort()]);
      for (const [name, c] of Object.entries(columns)) {
        const described = (BACKUP_SHAPES[t] as Record<string, { absent?: unknown }>)[name];
        const addedLater = t === 'transactions' && name === 'scheduleId';
        expect([t, name, 'absent' in described, described.absent]).toEqual([t, name, c.hasDefault || addedLater, c.hasDefault ? c.default : addedLater ? null : undefined]);
      }
    }
  });

  test('every column named as an id is remapped', () => {
    for (const t of ALL_TABLES)
      for (const [name, described] of Object.entries(BACKUP_SHAPES[t] as Record<string, { isId: boolean }>))
        expect([t, name, described.isId]).toEqual([t, name, /^id$|Id$/.test(name)]);
  });
});

describe('a large file', () => {
  /** 20,000 transactions, a tenth of them in dollars, transfers and splits. */
  const large = (n: number) =>
    changed((f) => {
      const uuid = (i: number) => `01900000-0000-7000-9000-${String(i).padStart(12, '0')}`;
      const [normal, usd, split] = [inAccount(f, 'Cash', 'normal'), inAccount(f, 'Dollars', 'normal'), inAccount(f, 'Dollars', 'split')];
      const parts = f.subtransactions.filter((s) => s.transactionId === split.id);
      const out = tx(f, (t) => t.kind === 'transfer' && t.amount < 0 && t.transferAccountId === accountOf(f, 'بطاقة'));
      const into = tx(f, (t) => t.id === out.transferPeerId);
      for (let i = 0; i < n; i += 10) {
        for (let j = 0; j < 6; j++) f.transactions.push({ ...normal, id: uuid(i + j) });
        f.transactions.push({ ...usd, id: uuid(i + 6) }, { ...split, id: uuid(i + 7) });
        f.transactions.push({ ...out, id: uuid(i + 8), transferPeerId: uuid(i + 9) }, { ...into, id: uuid(i + 9), transferPeerId: uuid(i + 8) });
        parts.forEach((p, k) => f.subtransactions.push({ ...p, id: uuid(1e6 + i + k), transactionId: uuid(i + 7) }));
      }
    });

  test('is read and remapped in slices, in time that grows with its size', async () => {
    const run = async (n: number) => {
      const f = JSON.parse(large(n));
      let pauses = 0;
      const pause = async () => void pauses++;
      const checksum = await checksumOf(f, pause);
      expect(pauses).toBeGreaterThan(n / 64);
      const file = JSON.stringify({ ...f, checksum });
      pauses = 0;
      const start = performance.now();
      const backup = await readBackup(file, pause);
      await remapBackup(backup, OTHER_BUDGET, pause);
      expect(backup.rows.transactions.length).toBeGreaterThan(n);
      expect(backup.loose).toEqual(NONE);
      return { ms: performance.now() - start, pauses };
    };
    await run(5_000); // warm up
    const small = await run(5_000);
    const big = await run(20_000);
    // Four times the rows: a square would take sixteen times as long.
    expect(big.ms).toBeLessThan(small.ms * 9 + 200);
    expect(big.pauses).toBeGreaterThan(400);
  }, 60_000);
});
