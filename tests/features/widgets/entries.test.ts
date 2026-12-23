import { createMemoryRepository } from '../../../src/data/memoryRepository';
import { createServices } from '../../../src/data/services';
import type { CurrencyCode } from '../../../src/domain/currency';
import type { Account, Category, Transaction } from '../../../src/domain/types';
import { applyWidgetEntry, processPending, type WidgetEntry } from '../../../src/features/widgets/entries';

const BUDGET = 'b1';
const DATE = '2026-12-11';

async function setup(rates: Partial<Record<CurrencyCode, number>> = { IQD: 1000, USD: 1_310_000 }) {
  const repo = createMemoryRepository(BUDGET);
  const getRate = (c: CurrencyCode) => rates[c] as number;
  const services = createServices(repo, getRate);
  await services.seedBudget('Home', ['Groceries', 'Fuel']);
  const cats = await repo.list<Category>('categories');
  const cat = (name: string) => cats.find((c) => c.name === name)!.id;
  const account = (name: string, currency: CurrencyCode = 'IQD', type: Account['type'] = 'cash') =>
    services.createAccount({ name, type, currency, startingBalance: 0 });
  const person = await services.createCategory({ name: 'Lent to Ali', groupId: cats.find((c) => c.name === 'Groceries')!.groupId });
  const deps = { repo, services, budgetId: BUDGET, getRate };
  const rows = () => repo.list<Transaction>('transactions');
  return { repo, services, deps, cat, account, person, rows, rta: cats.find((c) => c.systemKey === 'rta')!.id };
}

let n = 0;
const entry = (over: Partial<WidgetEntry>): WidgetEntry => ({
  clientId: `entry-${n++}`, budgetId: BUDGET, kind: 'expense', amount: 25_000, accountId: '', date: DATE, ...over,
});

describe('applyWidgetEntry', () => {
  test('an entry whose payment was deleted, by the owner or by a restore, is not written again', async () => {
    const s = await setup();
    const cash = await s.account('Cash');
    const e = entry({ accountId: cash.id, categoryId: s.cat('Groceries') });
    await applyWidgetEntry(s.deps, e);
    await s.repo.softDelete('transactions', e.clientId);
    expect(await applyWidgetEntry(s.deps, e)).toMatchObject({ clientId: e.clientId, ok: true });
    expect(await s.repo.get('transactions', e.clientId)).toBeNull();
  });

  test('each of the 7 kinds writes the rows in the mapping table', async () => {
    const s = await setup();
    const cash = await s.account('Cash');
    const bank = await s.account('SuperQi', 'IQD', 'card');
    const loan = await s.account('Mum', 'IQD', 'liability');
    const food = s.cat('Groceries');
    const debt = s.cat('Fuel');
    const rowsOf = async (id: string) => (await s.rows()).filter((t) => t.id === id || t.transferPeerId === id);

    const expense = entry({ kind: 'expense', accountId: cash.id, categoryId: food });
    expect(await applyWidgetEntry(s.deps, expense)).toEqual({ clientId: expense.clientId, ok: true, label: 'IQD 25,000 · Groceries' });
    expect(await rowsOf(expense.clientId)).toMatchObject([{ accountId: cash.id, amount: -25_000, categoryId: food, kind: 'normal' }]);

    const income = entry({ kind: 'income', accountId: cash.id, categoryId: s.rta, amount: 9_000 });
    const incomeResult = await applyWidgetEntry(s.deps, income);
    expect(incomeResult).toMatchObject({ ok: true });
    expect(await rowsOf(income.clientId)).toMatchObject([{ accountId: cash.id, amount: 9_000, categoryId: s.rta }]);

    const transfer = entry({ kind: 'transfer', accountId: cash.id, toAccountId: bank.id, amount: 50_000 });
    expect(await applyWidgetEntry(s.deps, transfer)).toEqual({ clientId: transfer.clientId, ok: true, label: 'IQD 50,000 · Cash → SuperQi' });
    expect(await rowsOf(transfer.clientId)).toMatchObject([
      { id: transfer.clientId, accountId: cash.id, amount: -50_000, kind: 'transfer', categoryId: null },
      { accountId: bank.id, amount: 50_000, kind: 'transfer', categoryId: null },
    ]);

    const lent = entry({ kind: 'lent', accountId: cash.id, personId: s.person.id, amount: 10_000 });
    expect(await applyWidgetEntry(s.deps, lent)).toMatchObject({ ok: true, label: 'IQD 10,000 · Ali' });
    expect(await rowsOf(lent.clientId)).toMatchObject([{ accountId: cash.id, amount: -10_000, categoryId: s.person.id }]);

    const repaid = entry({ kind: 'repaid', accountId: cash.id, personId: s.person.id, amount: 4_000 });
    expect(await applyWidgetEntry(s.deps, repaid)).toMatchObject({ ok: true, label: 'IQD 4,000 · Ali' });
    expect(await rowsOf(repaid.clientId)).toMatchObject([{ accountId: cash.id, amount: 4_000, categoryId: s.person.id }]);

    const borrowed = entry({ kind: 'borrowed', accountId: cash.id, personId: loan.id, amount: 70_000 });
    expect(await applyWidgetEntry(s.deps, borrowed)).toMatchObject({ ok: true, label: 'IQD 70,000 · Mum → Cash' });
    expect(await rowsOf(borrowed.clientId)).toMatchObject([
      { id: borrowed.clientId, accountId: loan.id, amount: -70_000, categoryId: null },
      { accountId: cash.id, amount: 70_000, categoryId: s.rta },
    ]);

    const paid = entry({ kind: 'paidBack', accountId: cash.id, personId: loan.id, categoryId: debt, amount: 20_000 });
    expect(await applyWidgetEntry(s.deps, paid)).toMatchObject({ ok: true, label: 'IQD 20,000 · Cash → Mum' });
    expect(await rowsOf(paid.clientId)).toMatchObject([
      { id: paid.clientId, accountId: cash.id, amount: -20_000, categoryId: debt },
      { accountId: loan.id, amount: 20_000, categoryId: null },
    ]);
  });

  test('borrowed uses the given category instead of Ready to Assign', async () => {
    const s = await setup();
    const cash = await s.account('Cash');
    const loan = await s.account('Mum', 'IQD', 'liability');
    const e = entry({ kind: 'borrowed', accountId: cash.id, personId: loan.id, categoryId: s.cat('Fuel') });
    await applyWidgetEntry(s.deps, e);
    expect((await s.rows()).find((t) => t.accountId === cash.id)!.categoryId).toBe(s.cat('Fuel'));
  });

  test('applying the same entry twice creates one transaction and returns ok both times', async () => {
    const s = await setup();
    const cash = await s.account('Cash');
    const bank = await s.account('SuperQi');
    const e = entry({ accountId: cash.id, categoryId: s.cat('Groceries') });
    const t = entry({ kind: 'transfer', accountId: cash.id, toAccountId: bank.id });
    const first = await applyWidgetEntry(s.deps, e);
    const second = await applyWidgetEntry(s.deps, e);
    expect(second).toEqual(first);
    expect(second).toMatchObject({ ok: true, label: 'IQD 25,000 · Groceries' });
    const tFirst = await applyWidgetEntry(s.deps, t);
    expect(await applyWidgetEntry(s.deps, t)).toEqual(tFirst);
    expect(tFirst).toMatchObject({ label: 'IQD 25,000 · Cash → SuperQi' });
    expect((await s.rows()).filter((r) => r.kind !== 'normal' || r.name !== 'Starting balance')).toHaveLength(3);
  });

  test('entry for another budgetId is not applied', async () => {
    const s = await setup();
    const cash = await s.account('Cash');
    const e = entry({ budgetId: 'other', accountId: cash.id, categoryId: s.cat('Groceries') });
    expect(await applyWidgetEntry(s.deps, e)).toEqual({ clientId: e.clientId, ok: false, error: 'Different budget' });
    expect(await s.repo.get('transactions', e.clientId)).toBeNull();
  });

  test('closed or missing account or category fails and writes nothing', async () => {
    const s = await setup();
    const cash = await s.account('Cash');
    const old = await s.account('Old');
    await s.services.closeAccount(old.id);
    const bad: [WidgetEntry, string][] = [
      [entry({ accountId: old.id, categoryId: s.cat('Groceries') }), 'Account not found'],
      [entry({ accountId: 'nope', categoryId: s.cat('Groceries') }), 'Account not found'],
      [entry({ kind: 'transfer', accountId: cash.id, toAccountId: old.id }), 'Account not found'],
      [entry({ kind: 'transfer', accountId: cash.id, toAccountId: 'nope' }), 'Account not found'],
      [entry({ kind: 'transfer', accountId: cash.id }), 'Account not found'],
      [entry({ accountId: cash.id, categoryId: 'nope' }), 'Category not found'],
      [entry({ kind: 'lent', accountId: cash.id, personId: 'nope' }), 'Category not found'],
      [entry({ kind: 'borrowed', accountId: cash.id, personId: 'nope' }), 'Account not found'],
    ];
    const before = (await s.rows()).length;
    for (const [e, error] of bad) expect(await applyWidgetEntry(s.deps, e)).toEqual({ clientId: e.clientId, ok: false, error });
    expect(await s.rows()).toHaveLength(before);
  });

  test('USD account with no rate returns the services error and writes nothing', async () => {
    const withRate = await setup();
    const acct = await withRate.account('Dollars', 'USD');
    const noRate = createServices(withRate.repo, () => 0);
    const noRateDeps = { ...withRate.deps, services: noRate, getRate: () => 0 };
    const e = entry({ accountId: acct.id, categoryId: withRate.cat('Groceries'), amount: 1_250 });
    const result = await applyWidgetEntry(noRateDeps, e);
    expect(result).toMatchObject({ ok: false, error: expect.stringContaining('exchange rate for USD') });
    expect((await withRate.repo.get('transactions', e.clientId))).toBeNull();
  });

  test('USD expense uses the stored rate and a $ label', async () => {
    const s = await setup();
    const usd = await s.account('Dollars', 'USD');
    const e = entry({ accountId: usd.id, categoryId: s.cat('Groceries'), amount: 1_250 });
    expect(await applyWidgetEntry(s.deps, e)).toMatchObject({ ok: true, label: '$12.50 · Groceries' });
    expect(await s.repo.get('transactions', e.clientId)).toMatchObject({ amount: -1_250, rateMilli: 1_310_000 });
  });

  test('paidBack without categoryId fails', async () => {
    const s = await setup();
    const cash = await s.account('Cash');
    const loan = await s.account('Mum', 'IQD', 'liability');
    const e = entry({ kind: 'paidBack', accountId: cash.id, personId: loan.id });
    expect(await applyWidgetEntry(s.deps, e)).toEqual({ clientId: e.clientId, ok: false, error: 'Pick a category' });
  });

  test('transfer between the same account fails', async () => {
    const s = await setup();
    const cash = await s.account('Cash');
    const e = entry({ kind: 'transfer', accountId: cash.id, toAccountId: cash.id });
    expect(await applyWidgetEntry(s.deps, e)).toEqual({ clientId: e.clientId, ok: false, error: 'Pick two different accounts' });
  });

  test.each([0, -5, 1.5, NaN])('amount %p fails', async (amount) => {
    const s = await setup();
    const cash = await s.account('Cash');
    const e = entry({ accountId: cash.id, categoryId: s.cat('Groceries'), amount });
    expect(await applyWidgetEntry(s.deps, e)).toEqual({ clientId: e.clientId, ok: false, error: 'Amount must be more than 0' });
    expect(await s.repo.get('transactions', e.clientId)).toBeNull();
  });
});

describe('cross-currency entries', () => {
  test('USD 42.00 transfer to an IQD account converts at the stored rate', async () => {
    const s = await setup();
    const usd = await s.account('Cash USD', 'USD');
    const wallet = await s.account('SuperQi');
    const e = entry({ kind: 'transfer', accountId: usd.id, toAccountId: wallet.id, amount: 4_200 });
    expect(await applyWidgetEntry(s.deps, e)).toEqual({ clientId: e.clientId, ok: true, label: '$42.00 · Cash USD → SuperQi' });
    expect((await s.rows()).filter((t) => t.kind === 'transfer')).toMatchObject([
      { accountId: usd.id, amount: -4_200, amountIqd: -55_020 },
      { accountId: wallet.id, amount: 55_020, amountIqd: 55_020 },
    ]);
  });

  test('IQD 131,000 transfer to a USD account gives $100.00', async () => {
    const s = await setup();
    const usd = await s.account('Cash USD', 'USD');
    const wallet = await s.account('SuperQi');
    const e = entry({ kind: 'transfer', accountId: wallet.id, toAccountId: usd.id, amount: 131_000 });
    expect(await applyWidgetEntry(s.deps, e)).toMatchObject({ ok: true });
    expect((await s.rows()).find((t) => t.accountId === usd.id && t.kind === 'transfer')).toMatchObject({ amount: 10_000 });
  });

  test('borrowed from a USD liability into an IQD account converts', async () => {
    const s = await setup();
    const wallet = await s.account('SuperQi');
    const loan = await s.account('Mum USD', 'USD', 'liability');
    const e = entry({ kind: 'borrowed', accountId: wallet.id, personId: loan.id, amount: 4_200 });
    expect(await applyWidgetEntry(s.deps, e)).toMatchObject({ ok: true, label: '$42.00 · Mum USD → SuperQi' });
    expect((await s.rows()).filter((t) => t.kind === 'transfer')).toMatchObject([
      { accountId: loan.id, amount: -4_200 },
      { accountId: wallet.id, amount: 55_020, categoryId: s.rta },
    ]);
  });

  test('paidBack to a USD liability from an IQD account converts', async () => {
    const s = await setup();
    const wallet = await s.account('SuperQi');
    const loan = await s.account('Mum USD', 'USD', 'liability');
    const e = entry({ kind: 'paidBack', accountId: wallet.id, personId: loan.id, categoryId: s.cat('Fuel'), amount: 131_000 });
    expect(await applyWidgetEntry(s.deps, e)).toMatchObject({ ok: true });
    expect((await s.rows()).find((t) => t.accountId === loan.id && t.kind === 'transfer')).toMatchObject({ amount: 10_000 });
  });

  test('a missing rate fails with the rate error and an amount that rounds to zero is too small', async () => {
    const s = await setup();
    const usd = await s.account('Cash USD', 'USD');
    const wallet = await s.account('SuperQi');
    const e = entry({ kind: 'transfer', accountId: wallet.id, toAccountId: usd.id, amount: 1 });
    expect(await applyWidgetEntry(s.deps, e)).toEqual({ clientId: e.clientId, ok: false, error: 'Amount too small to convert' });
    const e2 = entry({ kind: 'transfer', accountId: usd.id, toAccountId: wallet.id });
    const r = await applyWidgetEntry({ ...s.deps, getRate: () => 0 }, e2);
    expect(r).toMatchObject({ ok: false, error: expect.stringContaining('exchange rate for USD') });
    expect(await s.repo.get('transactions', e.clientId)).toBeNull();
    expect(await s.repo.get('transactions', e2.clientId)).toBeNull();
  });
});

describe('processPending', () => {
  test('applies a queue in order, one result per entry; a failing middle entry does not stop the rest', async () => {
    const s = await setup();
    const cash = await s.account('Cash');
    const a = entry({ accountId: cash.id, categoryId: s.cat('Groceries'), amount: 1_000 });
    const bad = entry({ accountId: 'nope', categoryId: s.cat('Groceries') });
    const c = entry({ accountId: cash.id, categoryId: s.cat('Fuel'), amount: 2_000 });
    const results = await processPending(s.deps, [a, bad, c]);
    expect(results.map((r) => [r.clientId, r.ok])).toEqual([[a.clientId, true], [bad.clientId, false], [c.clientId, true]]);
    expect((await s.repo.get<Transaction>('transactions', a.clientId))!.updatedAt < (await s.repo.get<Transaction>('transactions', c.clientId))!.updatedAt).toBe(true);
  });

  test('replaying the whole queue creates nothing new', async () => {
    const s = await setup();
    const cash = await s.account('Cash');
    const queue = [entry({ accountId: cash.id, categoryId: s.cat('Groceries') }), entry({ accountId: cash.id, categoryId: s.cat('Fuel') })];
    const first = await processPending(s.deps, queue);
    const count = (await s.rows()).length;
    expect(await processPending(s.deps, queue)).toEqual(first);
    expect(await s.rows()).toHaveLength(count);
  });

  test('a saved entry whose label cannot be built still reports ok (with the amount), so a retry cannot duplicate it', async () => {
    const s = await setup();
    const cash = await s.account('Cash');
    const e = entry({ accountId: cash.id, categoryId: s.cat('Groceries') });
    const repo = {
      ...s.repo,
      get: async (table: string, id: string) => {
        // Category reads fail once the row is written (the label step), not before (validation).
        if (table === 'categories' && (await s.repo.get('transactions', e.clientId))) throw new Error('disk I/O error');
        return s.repo.get(table as any, id);
      },
    } as typeof s.repo;
    const deps = { ...s.deps, repo };
    expect(await applyWidgetEntry(deps, e)).toEqual({ clientId: e.clientId, ok: true, label: 'IQD 25,000' });
    expect(await applyWidgetEntry(deps, e)).toEqual({ clientId: e.clientId, ok: true, label: 'IQD 25,000' });
    expect((await s.rows()).filter((t) => t.id === e.clientId)).toHaveLength(1);
  });

  test('never throws when the repository fails', async () => {
    const s = await setup();
    const cash = await s.account('Cash');
    const broken = { ...s.deps, repo: { ...s.repo, get: async () => { throw new Error('disk full'); } } };
    const e = entry({ accountId: cash.id });
    expect(await processPending(broken, [e])).toEqual([{ clientId: e.clientId, ok: false, error: 'disk full' }]);
  });
});
