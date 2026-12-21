import fs from 'fs';
import {
  ADJUSTMENT_NAME,
  adjustmentId,
  buildImportPlan,
  rowId,
  suggestMapping,
  type PlanInput,
} from '../../src/domain/importPlan';
import { parseMoneyLover, type MlFile } from '../../src/domain/moneyLover';
import { decodeText } from '../../src/domain/textDecode';
import type { Account, Category } from '../../src/domain/types';

const read = (n: string) => decodeText(new Uint8Array(fs.readFileSync(`tests/fixtures/moneylover/${n}`)));
const file = parseMoneyLover(read('semicolon-dmy.csv'));

const meta = { budgetId: 'b1', updatedAt: '', deleted: false };
const account = (id: string, name: string, currency: Account['currency'], type: Account['type'] = 'cash'): Account => ({
  ...meta,
  id,
  name,
  type,
  currency,
  closed: false,
  sort: 0,
  icon: null,
});
const category = (id: string, name: string, systemKey: Category['systemKey'] = null): Category => ({
  ...meta,
  id,
  groupId: 'g',
  name,
  sort: 0,
  hidden: false,
  icon: null,
  color: null,
  systemKey,
  target: null,
});

const accounts = [account('acash', 'Cash', 'IQD'), account('ausd', 'Dollars', 'USD')];
const categories = [category('groceries', 'Groceries'), category('rta', 'Inflow', 'rta')];
const afib = account('afib', 'FIB', 'IQD', 'wallet');

/** Cash existing with one other live row; FIB new; keepBalances on. */
const base = (over: Partial<PlanInput> = {}): PlanInput => ({
  budgetId: 'b1',
  file,
  accounts: [...accounts, afib],
  accountIdByWallet: { Cash: 'acash', FIB: 'afib' },
  categoryIdByName: { 'Food & Beverage': 'food', Salary: 'rta' },
  payeeIdByName: { Ali: 'pali' },
  rtaId: 'rta',
  feeCategoryId: 'fees',
  rateFor: (c) => (c === 'IQD' ? 1000 : 1_310_000),
  existing: new Set(),
  transactions: [{ id: 'other', accountId: 'acash', kind: 'adjustment', deleted: false }],
  keepBalances: true,
  newAccountIds: new Set(['afib']),
  ...over,
});
const idOfLine = (f: MlFile, l: number) => rowId('b1', f.rows.find((x) => x.line === l)!.key);

test('suggestMapping: wallets by name and currency, categories by normalised name, income to Ready to Assign', () => {
  const m = suggestMapping(file, accounts, categories);
  expect(m.wallets).toEqual({ Cash: { kind: 'existing', accountId: 'acash' }, FIB: { kind: 'new', name: 'FIB', type: 'wallet', currency: 'IQD' } });
  expect(m.categories).toEqual({ 'Food & Beverage': { kind: 'new', name: 'Food & Beverage' }, Salary: { kind: 'existing', categoryId: 'rta' } });
  expect(m.keepBalances).toBe(true);

  const other = parseMoneyLover(
    'Date;Amount;Currency;Wallet;Category\n05/12/2026;-1;USD; cash ;groceries\n05/12/2026;-1.000;IQD;My Cash;READY  to assign\n',
  );
  const m2 = suggestMapping(other, accounts, categories);
  // ' cash ' is USD, so it does not match the IQD Cash account; 'My Cash' gets type cash.
  expect(m2.wallets.cash).toEqual({ kind: 'new', name: 'cash', type: 'cash', currency: 'USD' });
  expect(m2.wallets['My Cash']).toEqual({ kind: 'new', name: 'My Cash', type: 'cash', currency: 'IQD' });
  expect(m2.categories).toEqual({
    groceries: { kind: 'existing', categoryId: 'groceries' },
    'READY  to assign': { kind: 'existing', categoryId: 'rta' },
  });
});

test('buildImportPlan: ids, transfer pair, unpaired transfer, approved history, adjustment first', () => {
  const plan = buildImportPlan(base());
  expect(plan.imported).toBe(6);
  expect(plan.alreadyImported).toBe(0);
  expect(plan.adjustments).toBe(1);
  expect(plan.rows).toHaveLength(7);
  expect(plan.rows[0]).toMatchObject({
    id: adjustmentId('b1', 'acash', file.digest),
    accountId: 'acash',
    date: '2026-12-04',
    amount: -75_000,
    amountIqd: -75_000,
    kind: 'adjustment',
    name: ADJUSTMENT_NAME,
    categoryId: 'rta',
    approved: true,
    cleared: 'cleared',
  });
  expect(ADJUSTMENT_NAME).toBe('Balance adjustment before import');
  const byLine = (l: number) => plan.rows.find((r) => r.id === idOfLine(file, l))!;
  expect(byLine(5)).toMatchObject({ kind: 'transfer', accountId: 'afib', amount: -200_000, transferPeerId: byLine(6).id, transferAccountId: 'acash', categoryId: null });
  expect(byLine(6)).toMatchObject({ kind: 'transfer', accountId: 'acash', amount: 200_000, transferPeerId: byLine(5).id, transferAccountId: 'afib' });
  expect(byLine(9)).toMatchObject({ kind: 'normal', categoryId: null, name: 'to Ali', payeeId: 'pali', transferPeerId: null });
  expect(byLine(4)).toMatchObject({ categoryId: 'rta', amount: 1_500_000, amountIqd: 1_500_000, rateMilli: 1000 });
  expect(byLine(2)).toMatchObject({ categoryId: 'food', amount: -25_000, name: 'غداء', date: '2026-12-05', time: null, payeeId: null });
  expect(byLine(3).id).not.toBe(byLine(2).id);
  expect(plan.rows.every((r) => r.approved && r.cleared === 'cleared' && r.scheduleId === null && r.categorySource === 'manual')).toBe(true);
  expect(plan.rows.slice(1).map((r) => r.id)).toEqual([2, 3, 4, 5, 6, 9].map((l) => idOfLine(file, l)));
  expect(rowId('b1', 'k')).not.toBe(rowId('b2', 'k'));
  expect(adjustmentId('b1', 'acash', 'd1')).not.toBe(adjustmentId('b1', 'acash', 'd2'));
  // Pure and deterministic.
  expect(buildImportPlan(base())).toEqual(plan);
});

test('existing ids are skipped and counted; a pair with both legs stored is skipped', () => {
  const both = buildImportPlan(base({ existing: new Set([2, 5, 6].map((l) => idOfLine(file, l))) }));
  expect(both).toMatchObject({ imported: 3, alreadyImported: 3, adjustments: 1 });
  expect(both.rows[0]).toMatchObject({ accountId: 'acash', amount: 100_000, date: '2026-12-04' });
  expect(both.rows.map((r) => r.id)).toEqual([adjustmentId('b1', 'acash', file.digest), ...[3, 4, 9].map((l) => idOfLine(file, l))]);
});

test('a pair with only one leg stored writes the missing leg (an interrupted import heals)', () => {
  // existing = { line 2, line 6 }: the in leg is stored as a live transfer pointing at its out leg, which is not.
  const stored = { id: idOfLine(file, 6), accountId: 'acash', kind: 'transfer' as const, deleted: false, transferPeerId: idOfLine(file, 5) };
  const plan = buildImportPlan(
    base({ existing: new Set([idOfLine(file, 2), idOfLine(file, 6)]), transactions: [...base().transactions, stored] }),
  );
  expect(plan).toMatchObject({ imported: 4, alreadyImported: 2, adjustments: 1 });
  expect(plan.rows[0]).toMatchObject({ accountId: 'acash', amount: 100_000, date: '2026-12-04' });
  expect(plan.rows.find((r) => r.id === idOfLine(file, 5))).toMatchObject({
    kind: 'transfer',
    accountId: 'afib',
    amount: -200_000,
    transferPeerId: idOfLine(file, 6),
    transferAccountId: 'acash',
  });
  expect(plan.rows.some((r) => r.id === idOfLine(file, 6))).toBe(false);
});

const plainOutLeg = (plan: ReturnType<typeof buildImportPlan>) => {
  expect(plan).toMatchObject({ imported: 4, alreadyImported: 2, adjustments: 1 });
  expect(plan.rows.some((r) => r.id === idOfLine(file, 6))).toBe(false);
  expect(plan.rows.find((r) => r.id === idOfLine(file, 5))).toMatchObject({
    kind: 'normal',
    accountId: 'afib',
    amount: -200_000,
    amountIqd: -200_000,
    categoryId: null,
    transferPeerId: null,
    transferAccountId: null,
  });
};

test('the missing leg imports as a plain row when the stored leg is a plain row (an earlier export had it unpaired)', () => {
  const stored = { id: idOfLine(file, 6), accountId: 'acash', kind: 'normal' as const, deleted: false, transferPeerId: null };
  plainOutLeg(buildImportPlan(base({ existing: new Set([idOfLine(file, 2), idOfLine(file, 6)]), transactions: [...base().transactions, stored] })));
});

test('the missing leg imports as a plain row when the stored leg was deleted (live or not listed)', () => {
  const existing = new Set([idOfLine(file, 2), idOfLine(file, 6)]);
  const deleted = { id: idOfLine(file, 6), accountId: 'acash', kind: 'transfer' as const, deleted: true, transferPeerId: idOfLine(file, 5) };
  plainOutLeg(buildImportPlan(base({ existing, transactions: [...base().transactions, deleted] })));
  // The repository lists live rows only, so a soft-deleted leg is usually just absent.
  plainOutLeg(buildImportPlan(base({ existing })));
});

test('the missing leg imports as a plain row when the stored leg is a transfer to some other row', () => {
  const stored = { id: idOfLine(file, 6), accountId: 'acash', kind: 'transfer' as const, deleted: false, transferPeerId: 'elsewhere' };
  plainOutLeg(buildImportPlan(base({ existing: new Set([idOfLine(file, 2), idOfLine(file, 6)]), transactions: [...base().transactions, stored] })));
});

test('the two legs of a pair sit together in the plan, out then in, at the first leg\'s position', () => {
  const f = parseMoneyLover(
    [
      'Date;Amount;Currency;Wallet;Category',
      '14/12/2026;200.000;IQD;Cash;Incoming Transfer',
      '14/12/2026;-5.000;IQD;Cash;Food & Beverage',
      '14/12/2026;-1.000;IQD;FIB;Food & Beverage',
      '14/12/2026;-200.000;IQD;FIB;Outgoing Transfer',
      '15/12/2026;-2.000;IQD;FIB;Food & Beverage',
    ].join('\n'),
  );
  const plan = buildImportPlan(base({ file: f, keepBalances: false }));
  expect(plan.rows.map((r) => f.rows.find((x) => rowId('b1', x.key) === r.id)!.line)).toEqual([5, 2, 3, 4, 6]);
  expect(plan.rows[0]).toMatchObject({ kind: 'transfer', amount: -200_000, transferPeerId: plan.rows[1].id });
});

test("no adjustment for a new account, an account with only this file's rows, keepBalances off, or an existing adjustment id", () => {
  // Cash new.
  expect(buildImportPlan(base({ newAccountIds: new Set(['afib', 'acash']) })).adjustments).toBe(0);
  // Cash only has this file's rows (and a deleted and a revaluation row).
  const own = [
    { id: idOfLine(file, 2), accountId: 'acash', kind: 'normal' as const, deleted: false },
    { id: 'gone', accountId: 'acash', kind: 'normal' as const, deleted: true },
    { id: 'reval', accountId: 'acash', kind: 'revaluation' as const, deleted: false },
  ];
  expect(buildImportPlan(base({ transactions: own })).adjustments).toBe(0);
  expect(buildImportPlan(base({ keepBalances: false })).adjustments).toBe(0);
  const adj = buildImportPlan(base({ existing: new Set([adjustmentId('b1', 'acash', file.digest)]) }));
  expect(adj).toMatchObject({ adjustments: 0, imported: 6, alreadyImported: 0 });
  expect(adj.rows).toHaveLength(6);
  // FIB with other data, and an account with no new rows, gets none either.
  const all = buildImportPlan(
    base({
      newAccountIds: new Set(),
      transactions: [
        { id: 'x', accountId: 'afib', kind: 'normal', deleted: false },
        { id: 'y', accountId: 'acash', kind: 'normal', deleted: false },
      ],
      existing: new Set([2, 3, 5, 6, 9].map((l) => idOfLine(file, l))),
    }),
  );
  expect(all.adjustments).toBe(1);
  expect(all.rows[0]).toMatchObject({ accountId: 'afib', amount: -1_500_000, date: '2026-12-12' });
});

test('USD rows use the current rate for amountIqd', () => {
  const usd = parseMoneyLover('Date;Amount;Currency;Wallet;Category\n05/12/2026;-12.50;USD;Dollars;Food\n');
  const plan = buildImportPlan(
    base({
      file: usd,
      accountIdByWallet: { Dollars: 'ausd' },
      categoryIdByName: { Food: 'food' },
      transactions: [{ id: 'o', accountId: 'ausd', kind: 'normal', deleted: false }],
    }),
  );
  const row = plan.rows.find((r) => r.kind === 'normal')!;
  expect(row).toMatchObject({ accountId: 'ausd', amount: -1_250, amountIqd: -16_375, rateMilli: 1_310_000 });
  expect(plan.rows[0]).toMatchObject({ kind: 'adjustment', amount: 1_250, amountIqd: 16_375, rateMilli: 1_310_000, date: '2026-12-04' });
});

test('rows into an I owe account carry no category', () => {
  const card = account('acard', 'Card', 'IQD', 'liability');
  const plan = buildImportPlan(
    base({
      accounts: [...accounts, afib, card],
      accountIdByWallet: { Cash: 'acard', FIB: 'afib' },
      transactions: [{ id: 'o', accountId: 'acard', kind: 'adjustment', deleted: false }],
    }),
  );
  const onCard = plan.rows.filter((r) => r.accountId === 'acard');
  expect(onCard.length).toBe(5);
  expect(onCard.every((r) => r.categoryId === null)).toBe(true);
  expect(onCard[0]).toMatchObject({ kind: 'adjustment', amount: -75_000 });
  // The pair FIB → Card is a liability transfer with no category on either leg.
  const leg = plan.rows.find((r) => r.id === idOfLine(file, 5))!;
  expect(leg).toMatchObject({ kind: 'transfer', categoryId: null, transferAccountId: 'acard' });
});

test('a pair whose two wallets map to the same account imports as two plain rows', () => {
  const plan = buildImportPlan(base({ accountIdByWallet: { Cash: 'acash', FIB: 'acash' }, newAccountIds: new Set() }));
  expect(plan.imported).toBe(6);
  for (const l of [5, 6]) {
    expect(plan.rows.find((r) => r.id === idOfLine(file, l))).toMatchObject({
      kind: 'normal',
      accountId: 'acash',
      categoryId: null,
      transferPeerId: null,
      transferAccountId: null,
    });
  }
});
