/**
 * @jest-environment node
 */
import { readFileSync } from 'fs';
import type { TableName } from '../../src/data/repository';
import { toDb } from '../../src/data/supabaseRepository';
import { type Backup, BackupError, readBackup, remapBackup } from '../../src/domain/backup';
import { computeBudget } from '../../src/domain/budget';
import { toIqd } from '../../src/domain/money';
import { occurrenceAt } from '../../src/domain/schedule';
import { EXPORT_TABLES, exportJson } from '../../src/platform/export';
import { fullBudget, type Json, NOW, OTHER_BUDGET } from '../support/fullBudget';
import { startPglite, type TestPg } from '../support/pglite';

let text: string;
/** The same without the checksum, to see what the other checks find. */
let bare: string;
let db: TestPg;
beforeAll(async () => {
  text = await exportJson((await fullBudget()).repo, NOW);
  bare = JSON.stringify({ ...JSON.parse(text), checksum: undefined }, null, 2);
  db = startPglite();
  await db.exec(`create schema auth; create table auth.users (id uuid primary key);
    create function auth.uid() returns uuid language sql stable as $$ select null::uuid $$;
    create role authenticated; create role anon;`);
  for (const m of ['0001_init', '0002_scheduled', '0003_budget_settings']) await db.exec(readFileSync(`supabase/migrations/${m}.sql`, 'utf8'));
}, 90_000);
afterAll(() => db.close());

/** Writes the rows of `names` as a sync does, then takes them back. Throws what Postgres says of a row it refuses. */
async function toServer(backup: Backup, names: readonly TableName[]) {
  await db.exec('begin');
  try {
    for (const t of new Set<TableName>(['budgets', ...names])) {
      const rows = backup.rows[t].map((r) => toDb(r));
      if (rows.length === 0) continue;
      const columns = Object.keys(rows[0]).join(', ');
      const sent = await db.query(`insert into ${t} (${columns}) select ${columns} from json_populate_recordset(null::${t}, $1) returning id`, [JSON.stringify(rows)]);
      expect(sent.rows).toHaveLength(rows.length);
    }
  } finally {
    await db.exec('rollback');
  }
}

test('the server takes every row of a backup, with its own ids and with new ones', async () => {
  const backup = await readBackup(text);
  await toServer(backup, EXPORT_TABLES);
  await toServer((await remapBackup(backup, OTHER_BUDGET)).backup, EXPORT_TABLES);
});

// ---------- Random damage ----------

/** The same numbers in every run (mulberry32). */
function randomFrom(seed: number) {
  return () => {
    seed = (seed + 0x6d2b79f5) | 0;
    let t = Math.imul(seed ^ (seed >>> 15), 1 | seed);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 2 ** 32;
  };
}

const JUNK = [null, undefined, true, false, 0, 1, -1, 1.5, 1e300, 2 ** 31, 2 ** 53, '', 'x', '__proto__', '1', '2026-02-30', '2026-12-24', '12:61', [], {}, '\u0000'];
const VALUES = new RegExp(`"(?:[^"\\\\]|\\\\.)*"|-?\\d+`, 'g');

/**
 * Columns where one other value is still something the owner or the app can have put there. The amounts of transactions
 * are not among them. Another rate passes only when it gives the same dinars, and another kind only when it fits the row.
 */
const FREE_COLUMNS: Partial<Record<TableName, string[]>> = {
  accounts: ['name', 'icon', 'closed', 'sort', 'type', 'currency'],
  category_groups: ['name', 'hidden', 'sort'],
  categories: ['name', 'icon', 'color', 'hidden', 'sort', 'target', 'groupId', 'systemKey'],
  payees: ['name', 'defaultCategoryId'],
  // Its id too: a schedule that was deleted leaves the payments it entered, which name it.
  scheduled_transactions: ['id', 'accountId', 'transferAccountId', 'categoryId', 'payeeId', 'name', 'amount', 'maxCount', 'endDate', 'remind', 'enteredCount', 'rule'],
  transactions: ['date', 'time', 'payeeId', 'categoryId', 'name', 'cleared', 'approved', 'categorySource', 'flag', 'scheduleId', 'kind', 'accountId', 'rateMilli'],
  subtransactions: ['categoryId', 'name'],
  assignments: ['categoryId', 'month', 'amountIqd'],
  transfer_shortcuts: ['name', 'fromAccountId', 'toAccountId', 'amount', 'fee'],
  rates: ['currency', 'rateMilli', 'source', 'effectiveAt', 'cleared'],
  budget_settings: ['value'],
};

/** What must hold in every budget that the app wrote, said in another way than in backup.ts. */
function expectWrittenByTheApp({ rows }: Backup) {
  const currency = new Map(rows.accounts.map((a) => [a.id, a.currency]));
  for (const t of rows.transactions) {
    const c = currency.get(t.accountId);
    const problem = (what: string) => expect(`${what}: ${JSON.stringify(t)}`).toBe('');
    if (new Date(`${t.date}T00:00:00Z`).toISOString().slice(0, 10) !== t.date) problem('date');
    if ((t.kind === 'normal' || t.kind === 'split') && c && toIqd(t.amount, c, t.rateMilli) !== t.amountIqd) problem('value');
    if ((t.kind === 'transfer') !== (t.transferPeerId !== null) || (t.kind === 'transfer') !== (t.transferAccountId !== null)) problem('sides');
    if (t.kind === 'transfer' && t.amount * t.amountIqd < 0) problem('direction');
  }
  for (const s of rows.scheduled_transactions) expect(s.nextDate).toBe(occurrenceAt(s, s.enteredCount));
  const view = computeBudget(rows, '2027-01');
  for (const n of [view.readyToAssign, view.needsCategory, ...Object.values(view.rows).map((r) => r.available)]) expect(Number.isSafeInteger(n)).toBe(true);
}

/** `text` with some damage to it, or to its rows. */
function damager(text: string) {
  const random = randomFrom(Number(process.env.SEED ?? 20261223));
  const pick = <T>(list: readonly T[]) => list[Math.floor(random() * list.length)];
  const places = [...text.matchAll(VALUES)];
  return (): string => {
    const f: Json = JSON.parse(text);
    const table = pick(EXPORT_TABLES.filter((t) => t !== 'budgets'));
    const row = pick(f[table]);
    const column = pick(Object.keys(row));
    switch (Math.floor(random() * 9)) {
      case 0: {
        const at = Math.floor(random() * text.length); // one byte
        return text.slice(0, at) + String.fromCharCode(32 + Math.floor(random() * 95)) + text.slice(at + 1);
      }
      case 1: {
        const m = pick(places); // one letter or digit of a value
        const at = m.index + 1 + Math.floor(random() * Math.max(1, m[0].length - 2));
        return text.slice(0, at) + pick([...'0123456789abcdef']) + text.slice(at + 1);
      }
      case 2:
        return text.slice(0, Math.floor(random() * text.length));
      case 3: {
        const at = Math.floor(random() * text.length);
        return text.slice(0, at) + text.slice(at + 1 + Math.floor(random() * 2_000));
      }
      case 4:
        f[table].splice(f[table].indexOf(row), 1);
        break;
      case 5:
        f[table].push({ ...row });
        break;
      case 6:
        row[column] = pick(JUNK);
        break;
      case 7:
        row[column] = pick(f[table])[column];
        break;
      default:
        row[column] = typeof row[column] === 'number' ? row[column] + pick([1, -1, 1_000_000]) : pick(f[pick(EXPORT_TABLES)]).id;
    }
    return JSON.stringify(f);
  };
}

test('random damage: refused, or still a budget that the app can have written', async () => {
  const original = await readBackup(bare);
  const outcome = { refused: 0, loose: 0, silent: 0, same: 0 };
  const silentColumns = new Set<string>();

  const damage = damager(bare);
  for (let i = 0; i < 3_000; i++) {
    const file = damage();
    let backup: Backup;
    try {
      backup = await readBackup(file);
    } catch (e) {
      if (!(e instanceof BackupError)) throw e;
      outcome.refused++;
      continue;
    }
    const touched = EXPORT_TABLES.filter((t) => JSON.stringify(backup.rows[t]) !== JSON.stringify(original.rows[t]));
    if (touched.length === 0) {
      outcome.same++;
      continue;
    }
    expectWrittenByTheApp(backup);
    await toServer(backup, touched);
    if (Object.values(backup.loose).some((n) => n > 0)) {
      outcome.loose++;
      continue;
    }
    outcome.silent++;
    for (const t of touched) {
      if (backup.rows[t].length !== original.rows[t].length) continue; // a row less is no different from one never written
      backup.rows[t].forEach((r, n) => {
        const was = original.rows[t][n] as unknown as Record<string, unknown>;
        for (const [c, v] of Object.entries(r)) {
          if (JSON.stringify(v) === JSON.stringify(was[c])) continue;
          // Another id is only possible for a row that nothing else in the file names.
          if (c === 'id' && bare.split(was.id as string).length === 2) continue;
          // Nothing else in a file repeats these: how much a rate moved, and the sum of what an import rounded.
          const isImported = was.kind === 'adjustment' && (was.id as string)[14] === '5';
          if (t === 'transactions' && (was.kind === 'revaluation' ? c === 'amountIqd' : isImported && /^amount/.test(c))) continue;
          silentColumns.add(`${t}.${c}`);
        }
      });
    }
  }
  const free = new Set(Object.entries(FREE_COLUMNS).flatMap(([t, cs]) => cs.map((c) => `${t}.${c}`)));
  expect([...silentColumns].filter((c) => !free.has(c) && !c.endsWith('.updatedAt'))).toEqual([]);
  // The test did see each of the outcomes.
  expect(outcome.refused).toBeGreaterThan(1_500);
  expect(outcome.loose).toBeGreaterThan(50);
  expect(outcome.silent).toBeGreaterThan(50);
  if (process.env.SHOW_OUTCOME) process.stdout.write(`${JSON.stringify(outcome)} ${[...silentColumns].sort().join(' ')}\n`);
}, 180_000);

test('random damage to a file with a checksum: refused, unless it changed nothing', async () => {
  const original = await readBackup(text);
  const damage = damager(text);
  const outcome = { refused: 0, same: 0 };
  for (let i = 0; i < 3_000; i++) {
    const file = damage();
    try {
      expect(await readBackup(file)).toEqual(original);
      outcome.same++;
    } catch (e) {
      if (!(e instanceof BackupError)) throw e;
      outcome.refused++;
    }
  }
  // White space, and a value replaced by the same one.
  expect(outcome.same).toBeGreaterThan(50);
  expect(outcome.refused).toBeGreaterThan(2_000);
}, 180_000);
