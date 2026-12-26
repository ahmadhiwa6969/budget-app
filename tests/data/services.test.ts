import Database from 'better-sqlite3';
import { drizzle } from 'drizzle-orm/better-sqlite3';
import { migrate } from 'drizzle-orm/better-sqlite3/migrator';
import type { Repository } from '../../src/data/repository';
import { createSqliteRepository } from '../../src/data/sqliteRepository';
import { createServices } from '../../src/data/services';
import { today } from '../../src/data/serviceUtils';
import { computeBudget } from '../../src/domain/budget';
import { budgetSettingId } from '../../src/domain/budgetSettings';
import type { CurrencyCode } from '../../src/domain/currency';
import type {
  Account,
  Assignment,
  Budget,
  BudgetSetting,
  Category,
  CategoryGroup,
  Payee,
  Subtransaction,
  Transaction,
} from '../../src/domain/types';

const RATES: Partial<Record<CurrencyCode, number>> = { IQD: 1000, USD: 1_310_000 };
function setup(rates = RATES) {
  const db = drizzle(new Database(':memory:'));
  migrate(db, { migrationsFolder: './drizzle' });
  const repo = createSqliteRepository(db, 'b1');
  const svc = createServices(repo, (c) => rates[c] as number);
  return { repo, svc };
}
async function seeded(rates = RATES) {
  const ctx = setup(rates);
  await ctx.svc.seedBudget('Home', ['Groceries', 'Fuel', 'Rent']);
  const cats = await ctx.repo.list<Category>('categories');
  const byName = (n: string) => cats.find((c) => c.name === n)!.id;
  return { ...ctx, cats, byName };
}
const balance = async (repo: any, accountId: string) =>
  (await repo.list('transactions', { accountId })).reduce((s: number, t: Transaction) => s + t.amount, 0);
const D = '2026-12-09';

describe('seedBudget', () => {
  test('creates budget, selected groups/categories, Money owed and System', async () => {
    const { repo } = await seeded();
    const budgets = await repo.list<Budget>('budgets');
    expect(budgets).toHaveLength(1);
    expect(budgets[0]).toMatchObject({ name: 'Home', baseCurrency: 'IQD' });
    const groups = (await repo.list<CategoryGroup>('category_groups')).sort((a, b) => a.sort - b.sort);
    expect(groups.map((g) => [g.name, g.hidden])).toEqual([
      ['Bills', false],
      ['Everyday', false],
      ['Money owed', false],
      ['System', true],
      ['Fees & charges', false],
    ]);
    const cats = await repo.list<Category>('categories');
    const inGroup = (name: string) =>
      cats
        .filter((c) => c.groupId === groups.find((g) => g.name === name)!.id)
        .sort((a, b) => a.sort - b.sort)
        .map((c) => [c.name, c.systemKey, c.hidden]);
    expect(inGroup('Bills')).toEqual([['Rent', null, false]]);
    expect(inGroup('Everyday')).toEqual([
      ['Groceries', null, false],
      ['Fuel', null, false],
    ]);
    expect(inGroup('Money owed')).toEqual([]);
    expect(inGroup('System')).toEqual([
      ['Inflow: Ready to Assign', 'rta', true],
      ['Rate change', 'fx_rate_change', true],
    ]);
    expect(inGroup('Fees & charges')).toEqual([['Bank fees', 'bank_fees', false]]);
    // sort follows list order
    const everyday = cats.filter((c) => c.name === 'Groceries' || c.name === 'Fuel');
    expect(everyday.find((c) => c.name === 'Groceries')!.sort).toBeLessThan(everyday.find((c) => c.name === 'Fuel')!.sort);
  });

  test('unknown starter name throws', async () => {
    const { svc } = setup();
    await expect(svc.seedBudget('Home', ['Nope'])).rejects.toThrow(/Unknown starter/);
  });
});

describe('transactions', () => {
  test('addTransaction defaults: uncategorised, approved, uncleared, rate from getRate', async () => {
    const { svc } = await seeded();
    const usd = await svc.createAccount({ name: 'Dollars', type: 'cash', currency: 'USD', startingBalance: 0 });
    const t = await svc.addTransaction({ accountId: usd.id, date: D, amount: -1000 });
    expect(t).toMatchObject({ categoryId: null, kind: 'normal', approved: true, cleared: 'uncleared', rateMilli: 1_310_000, amountIqd: -13100, time: null, payeeId: null });
  });

  test('payee learns default category', async () => {
    const { repo, svc, byName } = await seeded();
    const acct = await svc.createAccount({ name: 'Cash', type: 'cash', currency: 'IQD', startingBalance: 0 });
    const t1 = await svc.addTransaction({ accountId: acct.id, date: D, amount: -5000, payeeName: 'Carrefour' });
    expect(t1.payeeId).not.toBeNull();
    let payees = await repo.list<Payee>('payees');
    expect(payees).toHaveLength(1);
    expect(payees[0].defaultCategoryId).toBeNull();
    const t2 = await svc.addTransaction({ accountId: acct.id, date: D, amount: -7000, payeeName: '  carrefour ', categoryId: byName('Groceries') });
    expect(t2.payeeId).toBe(t1.payeeId);
    expect(t2.categorySource).toBe('manual');
    payees = await repo.list<Payee>('payees');
    expect(payees).toHaveLength(1);
    expect(payees[0].defaultCategoryId).toBe(byName('Groceries'));
  });

  test('split: subs sum to parent; last sub absorbs IQD rounding', async () => {
    const { repo, svc, byName } = await seeded();
    const usd = await svc.createAccount({ name: 'Dollars', type: 'cash', currency: 'USD', startingBalance: 0 });
    // 1,310 IQD/USD: $0.05 -> 65.5 -> 66 each; 3 × 66 = 198, parent $0.15 -> 196.5 -> 197
    const t = await svc.addTransaction({
      accountId: usd.id,
      date: D,
      amount: -15,
      splits: [
        { categoryId: byName('Groceries'), amount: -5 },
        { categoryId: byName('Fuel'), amount: -5 },
        { categoryId: byName('Rent'), amount: -5, name: 'x' },
      ],
    });
    expect(t).toMatchObject({ kind: 'split', categoryId: null, amountIqd: -197 });
    const subs = await repo.list<Subtransaction>('subtransactions', { transactionId: t.id });
    expect(subs).toHaveLength(3);
    expect(subs.reduce((s, x) => s + x.amountIqd, 0)).toBe(-197);
    expect(subs.reduce((s, x) => s + x.amount, 0)).toBe(-15);
  });

  test('split amounts must equal parent', async () => {
    const { svc, byName } = await seeded();
    const a = await svc.createAccount({ name: 'Cash', type: 'cash', currency: 'IQD', startingBalance: 0 });
    await expect(
      svc.addTransaction({ accountId: a.id, date: D, amount: -100, splits: [{ categoryId: byName('Fuel'), amount: -90 }] }),
    ).rejects.toThrow(/split/i);
  });

  test('validation: date format, integer amount, rate', async () => {
    const { svc } = await seeded({ IQD: 1000, USD: 0 });
    const a = await svc.createAccount({ name: 'Cash', type: 'cash', currency: 'IQD', startingBalance: 0 });
    await expect(svc.addTransaction({ accountId: a.id, date: '09/12/2026', amount: -1 })).rejects.toThrow(/date/);
    await expect(svc.addTransaction({ accountId: a.id, date: D, amount: 1.5 })).rejects.toThrow(/amount/);
    const u = await svc.createAccount({ name: 'Dollars', type: 'cash', currency: 'USD', startingBalance: 0 });
    await expect(svc.addTransaction({ accountId: u.id, date: D, amount: 1, rateMilli: -1 })).rejects.toThrow(/rate/);
    await expect(svc.createAccount({ name: 'U', type: 'cash', currency: 'USD', startingBalance: 100 })).rejects.toThrow(/rate/);
  });

  test('updateTransaction recomputes amountIqd and refuses reconciled unless forced', async () => {
    const { svc } = await seeded();
    const usd = await svc.createAccount({ name: 'Dollars', type: 'cash', currency: 'USD', startingBalance: 0 });
    const t = await svc.addTransaction({ accountId: usd.id, date: D, amount: -1000 });
    const u1 = await svc.updateTransaction(t.id, { amount: -2000 });
    expect(u1.amountIqd).toBe(-26200);
    const u2 = await svc.updateTransaction(t.id, { rateMilli: 1_500_000, cleared: 'reconciled' });
    expect(u2.amountIqd).toBe(-30000);
    await expect(svc.updateTransaction(t.id, { name: 'x' })).rejects.toThrow(/This transaction is reconciled, .* no longer match\.$/);
    const u3 = await svc.updateTransaction(t.id, { name: 'x', force: true });
    expect(u3.name).toBe('x');
  });

  test('deleting one transfer side deletes peer', async () => {
    const { repo, svc } = await seeded();
    const a = await svc.createAccount({ name: 'Card', type: 'card', currency: 'IQD', startingBalance: 0 });
    const b = await svc.createAccount({ name: 'Cash', type: 'cash', currency: 'IQD', startingBalance: 0 });
    const rows = await svc.addTransfer({ fromAccountId: a.id, toAccountId: b.id, amount: 1000, date: D });
    await svc.deleteTransaction(rows[1].id);
    expect(await repo.list<Transaction>('transactions')).toEqual([]);
  });
});

describe('transfers', () => {
  test('fee creates bank_fees expense', async () => {
    const { repo, svc, byName } = await seeded();
    const card = await svc.createAccount({ name: 'Card', type: 'card', currency: 'IQD', startingBalance: 0 });
    const cash = await svc.createAccount({ name: 'Cash', type: 'cash', currency: 'IQD', startingBalance: 0 });
    await svc.addTransfer({ fromAccountId: card.id, toAccountId: cash.id, amount: 250000, fee: 2000, date: D, name: 'ATM' });
    expect(await balance(repo, card.id)).toBe(-252000);
    expect(await balance(repo, cash.id)).toBe(250000);
    const fee = (await repo.list<Transaction>('transactions', { kind: 'normal' }))[0];
    expect(fee).toMatchObject({ categoryId: byName('Bank fees'), amountIqd: -2000, name: 'Transfer fee' });
  });

  test('USD→IQD exchange uses actual rate', async () => {
    const { repo, svc } = await seeded();
    const usd = await svc.createAccount({ name: 'Dollars', type: 'cash', currency: 'USD', startingBalance: 0 });
    const iqd = await svc.createAccount({ name: 'Cash', type: 'cash', currency: 'IQD', startingBalance: 0 });
    await svc.addTransfer({ fromAccountId: usd.id, toAccountId: iqd.id, amount: 10000, receivedAmount: 148000, date: D });
    const rows = await repo.list<Transaction>('transactions', { kind: 'transfer' });
    const f = rows.find((r) => r.accountId === usd.id)!;
    const t = rows.find((r) => r.accountId === iqd.id)!;
    expect([f.rateMilli, f.amountIqd]).toEqual([1_480_000, -148000]);
    expect([t.rateMilli, t.amountIqd]).toEqual([1000, 148000]);
  });

  test('transfer to same account throws; zero or negative rate throws', async () => {
    const { svc } = await seeded({ IQD: 1000, USD: -1 });
    const a = await svc.createAccount({ name: 'Cash', type: 'cash', currency: 'IQD', startingBalance: 0 });
    await expect(svc.addTransfer({ fromAccountId: a.id, toAccountId: a.id, amount: 1, date: D })).rejects.toThrow(/same account/);
    const u = await svc.createAccount({ name: 'Dollars', type: 'cash', currency: 'USD', startingBalance: 0 });
    const v = await svc.createAccount({ name: 'Dollars 2', type: 'cash', currency: 'USD', startingBalance: 0 });
    await expect(svc.addTransfer({ fromAccountId: u.id, toAccountId: v.id, amount: 1, date: D })).rejects.toThrow(/rate/);
    await expect(svc.addTransaction({ accountId: u.id, date: D, amount: 1 })).rejects.toThrow(/rate/);
  });

  test('shortcuts save and list', async () => {
    const { svc } = await seeded();
    const s = await svc.saveShortcut({ name: 'ATM', fromAccountId: 'a', toAccountId: 'b', amount: 250000, fee: 2000 });
    expect(await svc.listShortcuts()).toEqual([s]);
  });
});

describe('assignments', () => {
  test('assign sets value; moveMoney keeps total assigned constant', async () => {
    const { repo, svc, byName } = await seeded();
    await svc.assign(byName('Groceries'), '2026-12', 300000);
    await svc.assign(byName('Groceries'), '2026-12', 200000);
    await svc.assign(byName('Fuel'), '2026-12', 50000);
    const total = async () => (await repo.list<Assignment>('assignments')).reduce((s, a) => s + a.amountIqd, 0);
    expect(await total()).toBe(250000);
    await svc.moveMoney(byName('Groceries'), byName('Fuel'), '2026-12', 70000);
    await svc.moveMoney(byName('Groceries'), byName('Rent'), '2026-12', 10000);
    expect(await total()).toBe(250000);
    const get = async (n: string) => (await repo.list<Assignment>('assignments', { categoryId: byName(n) }))[0].amountIqd;
    expect([await get('Groceries'), await get('Fuel'), await get('Rent')]).toEqual([120000, 120000, 10000]);
  });
});

describe('assignMany', () => {
  test('adds to current assignments atomically, reusing the (category, month) row', async () => {
    const { repo, svc, byName } = await seeded();
    await svc.assign(byName('Groceries'), '2026-12', 100000);
    const before = (await repo.list<Assignment>('assignments', { categoryId: byName('Groceries') }))[0];
    await svc.assignMany('2026-12', { [byName('Groceries')]: 25000, [byName('Fuel')]: 40000 });
    const rows = await repo.list<Assignment>('assignments', { month: '2026-12' });
    const get = (n: string) => rows.filter((a) => a.categoryId === byName(n)).map((a) => a.amountIqd);
    expect(get('Groceries')).toEqual([125000]);
    expect(get('Fuel')).toEqual([40000]);
    expect(rows.find((a) => a.categoryId === byName('Groceries'))!.id).toBe(before.id);
  });

  test('rolls back everything when one entry is invalid', async () => {
    const { repo, svc, byName } = await seeded();
    await expect(svc.assignMany('2026-12', { [byName('Fuel')]: 1000, [byName('Rent')]: 1.5 })).rejects.toThrow();
    expect(await repo.list<Assignment>('assignments')).toEqual([]);
    await expect(svc.assignMany('Dec', {})).rejects.toThrow(/Invalid month/);
  });
});

describe('categories', () => {
  test('deleteCategory requires replacement', async () => {
    const { repo, svc, byName } = await seeded();
    const g = byName('Groceries');
    const f = byName('Fuel');
    await expect(svc.deleteCategory(g, undefined as any)).rejects.toThrow(/replacement/);
    await expect(svc.deleteCategory(g, g)).rejects.toThrow(/replacement/);
    const a = await svc.createAccount({ name: 'Cash', type: 'cash', currency: 'IQD', startingBalance: 0 });
    const t = await svc.addTransaction({ accountId: a.id, date: D, amount: -100, categoryId: g, payeeName: 'Shop' });
    const s = await svc.addTransaction({ accountId: a.id, date: D, amount: -100, splits: [{ categoryId: g, amount: -60 }, { categoryId: f, amount: -40 }] });
    await svc.assign(g, '2026-11', 1000);
    await svc.assign(g, '2026-12', 2000);
    await svc.assign(f, '2026-12', 500);
    await svc.deleteCategory(g, f);
    expect(await repo.get<Category>('categories', g)).toBeNull();
    expect((await repo.get<Transaction>('transactions', t.id))!.categoryId).toBe(f);
    const subs = await repo.list<Subtransaction>('subtransactions', { transactionId: s.id });
    expect(subs.every((x) => x.categoryId === f)).toBe(true);
    const asg = (await repo.list<Assignment>('assignments')).map((x) => [x.categoryId, x.month, x.amountIqd]).sort();
    expect(asg).toEqual([
      [f, '2026-11', 1000],
      [f, '2026-12', 2500],
    ]);
    expect((await repo.list<Payee>('payees'))[0].defaultCategoryId).toBe(f);
  });

  test('mergeCategories moves everything to target; system categories cannot be deleted', async () => {
    const { repo, svc, byName } = await seeded();
    await svc.assign(byName('Rent'), '2026-12', 7);
    await svc.mergeCategories(byName('Rent'), byName('Fuel'));
    expect(await repo.get('categories', byName('Rent'))).toBeNull();
    expect((await repo.list<Assignment>('assignments'))[0]).toMatchObject({ categoryId: byName('Fuel'), amountIqd: 7 });
    await expect(svc.deleteCategory(byName('Bank fees'), byName('Fuel'))).rejects.toThrow(/system/);
  });

  test('create, update, hide, reorder', async () => {
    const { repo, svc, byName } = await seeded();
    const groups = await repo.list<CategoryGroup>('category_groups');
    const bills = groups.find((g) => g.name === 'Bills')!;
    const c = await svc.createCategory({ groupId: bills.id, name: 'Gym' });
    expect(c).toMatchObject({ name: 'Gym', hidden: false, systemKey: null, sort: 1 });
    expect((await svc.updateCategory(c.id, { name: 'Gym & sport' })).name).toBe('Gym & sport');
    expect((await svc.hideCategory(c.id)).hidden).toBe(true);
    await svc.reorder('categories', [c.id, byName('Rent')]);
    expect((await repo.get<Category>('categories', c.id))!.sort).toBe(0);
    expect((await repo.get<Category>('categories', byName('Rent')))!.sort).toBe(1);
    const grp = await svc.createGroup('Kids');
    expect(grp).toMatchObject({ name: 'Kids', hidden: false });
  });
});

describe('accounts', () => {
  test('starting balance is RTA adjustment', async () => {
    const { repo, svc, byName } = await seeded();
    const a = await svc.createAccount({ name: 'Dollars', type: 'cash', currency: 'USD', startingBalance: 50000 });
    expect(a).toMatchObject({ name: 'Dollars', currency: 'USD', closed: false });
    const [t] = await repo.list<Transaction>('transactions', { accountId: a.id });
    expect(t).toMatchObject({
      kind: 'adjustment',
      categoryId: byName('Inflow: Ready to Assign'),
      name: 'Starting balance',
      cleared: 'cleared',
      amount: 50000,
      amountIqd: 655000,
      rateMilli: 1_310_000,
    });
    expect(t.date).toMatch(/^\d{4}-\d{2}-\d{2}$/);
    const z = await svc.createAccount({ name: 'Empty', type: 'wallet', currency: 'IQD', startingBalance: 0 });
    expect(await repo.list('transactions', { accountId: z.id })).toEqual([]);
  });

  test('deleteAccount refuses when transactions exist', async () => {
    const { repo, svc } = await seeded();
    const a = await svc.createAccount({ name: 'Cash', type: 'cash', currency: 'IQD', startingBalance: 1000 });
    await svc.addTransaction({ accountId: a.id, date: D, amount: -100 });
    await expect(svc.deleteAccount(a.id)).rejects.toThrow('This account has transactions. Close it instead.');
    await svc.closeAccount(a.id);
    expect((await repo.get<Account>('accounts', a.id))!.closed).toBe(true);
    const b = await svc.createAccount({ name: 'Empty', type: 'cash', currency: 'IQD', startingBalance: 0 });
    await svc.deleteAccount(b.id);
    expect(await repo.get('accounts', b.id)).toBeNull();
  });
});

describe('edit consistency (fix round 1)', () => {
  async function twoAccounts(currencyB: CurrencyCode = 'IQD') {
    const ctx = await seeded();
    const a = await ctx.svc.createAccount({ name: 'Card', type: 'card', currency: 'IQD', startingBalance: 0 });
    const b = await ctx.svc.createAccount({ name: 'B', type: 'cash', currency: currencyB, startingBalance: 0 });
    return { ...ctx, a, b };
  }

  test('updateTransaction refuses amount/rate/category/date/time patches on transfer rows', async () => {
    const { svc, a, b, byName } = await twoAccounts();
    const [f] = await svc.addTransfer({ fromAccountId: a.id, toAccountId: b.id, amount: 1000, date: D });
    for (const patch of [{ amount: -5 }, { rateMilli: 1000 }, { categoryId: byName('Fuel') }, { date: '2026-12-10' }, { time: '10:00' }])
      await expect(svc.updateTransaction(f.id, patch)).rejects.toThrow(/updateTransfer/);
    const ok = await svc.updateTransaction(f.id, { name: 'n', flag: 'red', cleared: 'cleared' });
    expect(ok).toMatchObject({ name: 'n', flag: 'red', cleared: 'cleared' });
  });

  test('updateTransfer changing amount keeps equal-opposite amountIqd and both ids', async () => {
    const { repo, svc, a, b } = await twoAccounts('USD');
    const [f, t] = await svc.addTransfer({ fromAccountId: a.id, toAccountId: b.id, amount: 150000, receivedAmount: 10000, date: D });
    // call with the to-side id
    const rows = await svc.updateTransfer(t.id, { fromAccountId: a.id, toAccountId: b.id, amount: 296000, receivedAmount: 20000, date: D, name: 'Buy USD' });
    expect(rows.map((r) => r.id).sort()).toEqual([f.id, t.id].sort());
    const nf = (await repo.get<Transaction>('transactions', f.id))!;
    const nt = (await repo.get<Transaction>('transactions', t.id))!;
    expect(nf).toMatchObject({ amount: -296000, amountIqd: -296000, rateMilli: 1000, transferPeerId: t.id, name: 'Buy USD' });
    expect(nt).toMatchObject({ amount: 20000, amountIqd: 296000, rateMilli: 1_480_000, transferPeerId: f.id });
    expect(await repo.list('transactions')).toHaveLength(2);
  });

  test('updateTransfer date change moves both sides; fee row untouched', async () => {
    const { repo, svc, a, b } = await twoAccounts();
    const [f, t, fee] = await svc.addTransfer({ fromAccountId: a.id, toAccountId: b.id, amount: 1000, fee: 100, date: D });
    await svc.updateTransfer(f.id, { fromAccountId: a.id, toAccountId: b.id, amount: 1000, date: '2026-12-01' });
    expect((await repo.get<Transaction>('transactions', f.id))!.date).toBe('2026-12-01');
    expect((await repo.get<Transaction>('transactions', t.id))!.date).toBe('2026-12-01');
    expect((await repo.get<Transaction>('transactions', fee.id))!).toMatchObject({ date: D, amount: -100 });
    await expect(svc.updateTransfer(fee.id, { fromAccountId: a.id, toAccountId: b.id, amount: 1, date: D })).rejects.toThrow(/not a transfer/);
  });

  test('split parent: rateMilli patch recomputes subs (Σ = parent); categoryId patch refused', async () => {
    const { repo, svc, byName } = await seeded();
    const usd = await svc.createAccount({ name: 'Dollars', type: 'cash', currency: 'USD', startingBalance: 0 });
    const s = await svc.addTransaction({
      accountId: usd.id,
      date: D,
      amount: -15,
      splits: [
        { categoryId: byName('Groceries'), amount: -5 },
        { categoryId: byName('Fuel'), amount: -5 },
        { categoryId: byName('Rent'), amount: -5 },
      ],
    });
    // 1,470: $0.05 -> 73.5 -> 74; parent $0.15 -> 220.5 -> 221; last = 221 - 148 = 73
    const u = await svc.updateTransaction(s.id, { rateMilli: 1_470_000 });
    expect(u.amountIqd).toBe(-221);
    const subs = (await repo.list<Subtransaction>('subtransactions', { transactionId: s.id })).sort((x, y) => (x.id < y.id ? -1 : 1));
    expect(subs.map((x) => x.amountIqd)).toEqual([-74, -74, -73]);
    await expect(svc.updateTransaction(s.id, { categoryId: byName('Fuel') })).rejects.toThrow(/split/);
  });

  test('IQD rows always use rateMilli 1000', async () => {
    const { svc } = await seeded();
    const a = await svc.createAccount({ name: 'Cash', type: 'cash', currency: 'IQD', startingBalance: 0 });
    const t = await svc.addTransaction({ accountId: a.id, date: D, amount: -500, rateMilli: 1_310_000 });
    expect(t).toMatchObject({ rateMilli: 1000, amountIqd: -500 });
    await expect(svc.updateTransaction(t.id, { rateMilli: 2000 })).rejects.toThrow(/IQD/);
  });

  test('deleteTransaction on a reconciled row requires force', async () => {
    const { repo, svc } = await seeded();
    const a = await svc.createAccount({ name: 'Cash', type: 'cash', currency: 'IQD', startingBalance: 0 });
    const t = await svc.addTransaction({ accountId: a.id, date: D, amount: -500 });
    await svc.updateTransaction(t.id, { cleared: 'reconciled' });
    await expect(svc.deleteTransaction(t.id)).rejects.toThrow(/reconciled/);
    await svc.deleteTransaction(t.id, { force: true });
    expect(await repo.get('transactions', t.id)).toBeNull();
  });

  test('split categoryIds must exist and not be rta/fx; rta/fx cannot be a replacement', async () => {
    const { svc, byName } = await seeded();
    const a = await svc.createAccount({ name: 'Cash', type: 'cash', currency: 'IQD', startingBalance: 0 });
    const split = (categoryId: string) =>
      svc.addTransaction({ accountId: a.id, date: D, amount: -10, splits: [{ categoryId: byName('Fuel'), amount: -5 }, { categoryId, amount: -5 }] });
    await expect(split('missing')).rejects.toThrow(/not found/);
    await expect(split(byName('Inflow: Ready to Assign'))).rejects.toThrow(/split/i);
    await expect(split(byName('Rate change'))).rejects.toThrow(/split/i);
    await expect(split(byName('Bank fees'))).resolves.toBeDefined();
    await expect(svc.deleteCategory(byName('Fuel'), byName('Inflow: Ready to Assign'))).rejects.toThrow(/replacement/);
    await expect(svc.mergeCategories(byName('Fuel'), byName('Rate change'))).rejects.toThrow(/replacement/);
  });
});

describe('rates services', () => {
  const live = (usd: number) => (async () => ({ ok: true, json: async () => ({ rates: { USD: 1, IQD: usd } }) })) as unknown as typeof fetch;
  const fxTotal = async (repo: any) =>
    (await repo.list('transactions', { kind: 'revaluation' })).reduce((s: number, t: Transaction) => s + t.amountIqd, 0);

  test('refreshRates writes live rate, revalues, and throttles hourly', async () => {
    const { repo, svc } = await seeded();
    const usd = await svc.createAccount({ name: 'USD', type: 'cash', currency: 'USD', startingBalance: 42000 });
    const t0 = new Date();
    await svc.refreshRates({ now: t0, fetchFn: live(1480) });
    expect(await fxTotal(repo)).toBe(71_400);
    expect((await repo.list<any>('rates'))[0]).toMatchObject({ currency: 'USD', rateMilli: 1_480_000, source: 'live' });
    const spy = jest.fn(live(1500));
    await svc.refreshRates({ now: new Date(t0.getTime() + 30 * 60_000), fetchFn: spy });
    expect(spy).not.toHaveBeenCalled();
    await svc.refreshRates({ now: new Date(t0.getTime() + 61 * 60_000), fetchFn: spy });
    expect(spy).toHaveBeenCalledTimes(1);
    expect(await repo.list('transactions', { kind: 'revaluation' })).toHaveLength(1);
    expect(await fxTotal(repo)).toBe(79_800);
    expect(usd.id).toBeTruthy();
  });

  test('manual rate overrides, clearing reverts and removes zero revaluation', async () => {
    const { repo, svc } = await seeded();
    await svc.createAccount({ name: 'USD', type: 'cash', currency: 'USD', startingBalance: 42000 });
    await svc.refreshRates({ fetchFn: live(1310) });
    expect(await fxTotal(repo)).toBe(0);
    await svc.setManualRate('USD', 1_480_000);
    expect(await fxTotal(repo)).toBe(71_400);
    await svc.clearManualRate('USD');
    expect(await fxTotal(repo)).toBe(0);
  });

  test('future-dated live rate does not count as fresh', async () => {
    const { svc } = await seeded();
    await svc.createAccount({ name: 'USD', type: 'cash', currency: 'USD', startingBalance: 42000 });
    const t0 = new Date();
    await svc.refreshRates({ now: new Date(t0.getTime() + 10 * 60_000), fetchFn: live(1480) });
    const spy = jest.fn(live(1500));
    await svc.refreshRates({ now: t0, fetchFn: spy });
    expect(spy).toHaveBeenCalledTimes(1);
  });

  test('closing an account then revaluing at the same rate adds nothing; closed carrier keeps one row', async () => {
    const { repo, svc } = await seeded();
    const a1 = await svc.createAccount({ name: 'U1', type: 'cash', currency: 'USD', startingBalance: 42000 });
    const a2 = await svc.createAccount({ name: 'U2', type: 'cash', currency: 'USD', startingBalance: 10000 });
    await svc.refreshRates({ fetchFn: live(1480) });
    const total = await fxTotal(repo);
    expect(total).toBe(52000 * 170 / 100);
    await svc.closeAccount(a2.id);
    await svc.setManualRate('USD', 1_480_000);
    expect(await fxTotal(repo)).toBe(total);
    expect(await repo.list('transactions', { kind: 'revaluation' })).toHaveLength(1);
    await svc.closeAccount(a1.id);
    await svc.setManualRate('USD', 1_500_000);
    expect(await repo.list('transactions', { kind: 'revaluation' })).toHaveLength(1);
    expect(await fxTotal(repo)).toBe(52000 * 190 / 100);
  });

  test('reconcileAccount adjusts to actual and locks cleared rows', async () => {
    const { repo, svc } = await seeded();
    const a = await svc.createAccount({ name: 'Cash', type: 'cash', currency: 'IQD', startingBalance: 100000 });
    const [open] = await repo.list<Transaction>('transactions', { accountId: a.id });
    await svc.updateTransaction(open.id, { cleared: 'cleared' });
    const adj = await svc.reconcileAccount(a.id, 90000, D);
    expect(adj).toMatchObject({ amount: -10000, amountIqd: -10000, kind: 'adjustment', cleared: 'reconciled' });
    const rows = await repo.list<Transaction>('transactions', { accountId: a.id });
    expect(rows.every((r) => r.cleared === 'reconciled')).toBe(true);
    expect(await svc.reconcileAccount(a.id, 90000, D)).toBeNull();
  });
});

describe('category groups and names', () => {
  const group = async (repo: any, name: string) =>
    (await repo.list('category_groups')).find((g: CategoryGroup) => g.name === name) as CategoryGroup;

  test('updateGroup renames and hides; blank name refused', async () => {
    const { repo, svc } = await seeded();
    const bills = await group(repo, 'Bills');
    await svc.updateGroup(bills.id, { name: '  Home bills ', hidden: true });
    expect(await repo.get<CategoryGroup>('category_groups', bills.id)).toMatchObject({ name: 'Home bills', hidden: true });
    await expect(svc.updateGroup(bills.id, { name: '   ' })).rejects.toThrow(/name is required/);
  });

  test('deleteGroup refuses groups with categories and the built-in groups, deletes an empty one', async () => {
    const { repo, svc } = await seeded();
    const bills = await group(repo, 'Bills');
    await expect(svc.deleteGroup(bills.id)).rejects.toThrow("Move or delete this group's categories first");
    for (const n of ['System', 'Money owed', 'Fees & charges'])
      await expect(svc.deleteGroup((await group(repo, n)).id)).rejects.toThrow(/cannot be deleted/);
    const empty = await svc.createGroup('Temp');
    await svc.deleteGroup(empty.id);
    expect(await repo.get<CategoryGroup>('category_groups', empty.id)).toBeNull();
  });

  test('duplicate or blank category names are refused within a group', async () => {
    const { repo, svc } = await seeded();
    const everyday = await group(repo, 'Everyday');
    await expect(svc.createCategory({ groupId: everyday.id, name: ' groceries ' })).rejects.toThrow(
      'A category with this name already exists in Everyday',
    );
    await expect(svc.createCategory({ groupId: everyday.id, name: ' ' })).rejects.toThrow(/name is required/);
    const fuel = (await repo.list<Category>('categories')).find((c) => c.name === 'Fuel')!;
    await expect(svc.updateCategory(fuel.id, { name: 'Groceries' })).rejects.toThrow(/already exists in Everyday/);
    await expect(svc.updateCategory(fuel.id, { name: 'Fuel' })).resolves.toBeTruthy(); // itself is fine
  });
});

describe('I owe (liability) accounts', () => {
  const debtPayments = async (svc: any, repo: any) => {
    const owed = (await repo.list('category_groups')).find((g: CategoryGroup) => g.name === 'Money owed') as CategoryGroup;
    return (await svc.createCategory({ groupId: owed.id, name: 'Debt payments' })) as Category;
  };

  test('createAccount stores the amount owed as a negative, uncategorised, cleared starting balance', async () => {
    const { repo, svc } = await seeded();
    const loan = await svc.createAccount({ name: 'Ali loan', type: 'liability', currency: 'IQD', startingBalance: 250_000 });
    const [t] = await repo.list<Transaction>('transactions', { accountId: loan.id });
    expect(t).toMatchObject({ kind: 'adjustment', name: 'Starting balance', categoryId: null, cleared: 'cleared', amount: -250_000, amountIqd: -250_000 });
    await expect(svc.createAccount({ name: 'Bad', type: 'liability', currency: 'IQD', startingBalance: -5 })).rejects.toThrow(/owe/);
  });

  test('addTransfer takes a category only when exactly one side is an I owe account', async () => {
    const { repo, svc, byName } = await seeded();
    const debt = await debtPayments(svc, repo);
    const cash = await svc.createAccount({ name: 'Cash', type: 'cash', currency: 'IQD', startingBalance: 0 });
    const card = await svc.createAccount({ name: 'Card', type: 'card', currency: 'IQD', startingBalance: 0 });
    const loan = await svc.createAccount({ name: 'Loan', type: 'liability', currency: 'IQD', startingBalance: 0 });
    const [f, t] = await svc.addTransfer({ fromAccountId: cash.id, toAccountId: loan.id, amount: 40_000, date: D, categoryId: debt.id });
    expect(f).toMatchObject({ accountId: cash.id, categoryId: debt.id });
    expect(t).toMatchObject({ accountId: loan.id, categoryId: null });
    await expect(svc.addTransfer({ fromAccountId: cash.id, toAccountId: card.id, amount: 1, date: D, categoryId: debt.id })).rejects.toThrow(/category/i);
    await expect(svc.addTransfer({ fromAccountId: cash.id, toAccountId: loan.id, amount: 1, date: D, categoryId: 'missing' })).rejects.toThrow(/not found/);
    await expect(
      svc.addTransfer({ fromAccountId: cash.id, toAccountId: loan.id, amount: 1, date: D, categoryId: byName('Rate change') }),
    ).rejects.toThrow(/Rate change/);
  });

  test('updateTransfer sets, keeps (when omitted) and drops the category', async () => {
    const { repo, svc, byName } = await seeded();
    const debt = await debtPayments(svc, repo);
    const cash = await svc.createAccount({ name: 'Cash', type: 'cash', currency: 'IQD', startingBalance: 0 });
    const card = await svc.createAccount({ name: 'Card', type: 'card', currency: 'IQD', startingBalance: 0 });
    const loan = await svc.createAccount({ name: 'Loan', type: 'liability', currency: 'IQD', startingBalance: 0 });
    const [f] = await svc.addTransfer({ fromAccountId: cash.id, toAccountId: loan.id, amount: 40_000, date: D });
    const get = (id: string) => repo.get<Transaction>('transactions', id) as Promise<Transaction>;
    await svc.updateTransfer(f.id, { fromAccountId: cash.id, toAccountId: loan.id, amount: 40_000, date: D, categoryId: debt.id });
    expect((await get(f.id)).categoryId).toBe(debt.id);
    await svc.updateTransfer(f.id, { fromAccountId: cash.id, toAccountId: loan.id, amount: 50_000, date: D });
    expect(await get(f.id)).toMatchObject({ amount: -50_000, categoryId: debt.id });
    // Borrowing back the other way: the category moves to the new on-budget (to) side.
    await svc.updateTransfer(f.id, { fromAccountId: loan.id, toAccountId: cash.id, amount: 50_000, date: D, categoryId: byName('Inflow: Ready to Assign') });
    const rows = await repo.list<Transaction>('transactions', { kind: 'transfer' });
    expect(rows.find((r) => r.accountId === cash.id)!.categoryId).toBe(byName('Inflow: Ready to Assign'));
    expect(rows.find((r) => r.accountId === loan.id)!.categoryId).toBeNull();
    // Now between two on-budget accounts: an omitted category is dropped, a given one refused.
    await svc.updateTransfer(f.id, { fromAccountId: card.id, toAccountId: cash.id, amount: 50_000, date: D });
    expect((await repo.list<Transaction>('transactions', { kind: 'transfer' })).map((r) => r.categoryId)).toEqual([null, null]);
    await expect(
      svc.updateTransfer(f.id, { fromAccountId: card.id, toAccountId: cash.id, amount: 1, date: D, categoryId: debt.id }),
    ).rejects.toThrow(/category/i);
  });

  test('invariant: Σ on-budget balances in IQD == RTA + Σ available', async () => {
    const { repo, svc, byName } = await seeded();
    const date = today();
    const month = date.slice(0, 7);
    const debt = await debtPayments(svc, repo);
    const rta = byName('Inflow: Ready to Assign');
    const cash = await svc.createAccount({ name: 'Cash', type: 'cash', currency: 'IQD', startingBalance: 300_000 });
    const usd = await svc.createAccount({ name: 'Dollars', type: 'cash', currency: 'USD', startingBalance: 10_000 });
    const loan = await svc.createAccount({ name: 'Ali loan', type: 'liability', currency: 'IQD', startingBalance: 500_000 });
    const usdLoan = await svc.createAccount({ name: 'Bank loan', type: 'liability', currency: 'USD', startingBalance: 20_000 });
    await svc.addTransaction({ accountId: cash.id, date, amount: 1_000_000, categoryId: rta }); // income
    await svc.addTransaction({ accountId: cash.id, date, amount: -60_000, categoryId: byName('Groceries') }); // spending
    await svc.addTransaction({ accountId: cash.id, date, amount: -7_000 }); // uncategorised
    await svc.addTransaction({ accountId: loan.id, date, amount: -15_000, categoryId: byName('Fuel') }); // on the loan: off-budget
    await svc.addTransfer({ fromAccountId: cash.id, toAccountId: loan.id, amount: 100_000, date, categoryId: debt.id }); // repayment
    await svc.addTransfer({ fromAccountId: usdLoan.id, toAccountId: usd.id, amount: 5_000, date, categoryId: rta }); // borrowed dollars
    await svc.addTransfer({ fromAccountId: cash.id, toAccountId: usd.id, amount: 131_000, receivedAmount: 10_000, date }); // on-budget move
    await svc.assign(byName('Groceries'), month, 80_000);
    await svc.assign(debt.id, month, 100_000);
    await svc.setManualRate('USD', 1_480_000); // revalues the on-budget USD only

    const [accounts, categories, transactions, subtransactions, assignments] = await Promise.all([
      repo.list<Account>('accounts'),
      repo.list<Category>('categories'),
      repo.list<Transaction>('transactions'),
      repo.list<Subtransaction>('subtransactions'),
      repo.list<Assignment>('assignments'),
    ]);
    const v = computeBudget({ accounts, categories, transactions, subtransactions, assignments }, month);
    const onBudget = new Set(accounts.filter((a) => a.type !== 'liability').map((a) => a.id));
    const balancesIqd = transactions.filter((t) => onBudget.has(t.accountId)).reduce((s, t) => s + t.amountIqd, 0);
    const available = Object.values(v.rows).reduce((s, r) => s + r.available, 0);
    expect(balancesIqd).toBe(v.readyToAssign + available);
    // The USD loan got no Rate change row; the debt repayment is spending, not a lost transfer.
    expect(transactions.filter((t) => t.kind === 'revaluation').map((t) => t.accountId)).toEqual([usd.id]);
    expect(v.rows[debt.id]).toMatchObject({ assigned: 100_000, activity: -100_000, available: 0 });
    // Σ on-budget: cash 300k+1M-60k-7k-100k-131k = 1,002,000; USD $250 at 1,480 = 370,000.
    expect(balancesIqd).toBe(1_372_000);
  });
});

describe('quick add support (task 15)', () => {
  const subsOf = async (repo: any, id: string) =>
    ((await repo.list('subtransactions', { transactionId: id })) as Subtransaction[]).sort((x, y) => (x.id < y.id ? -1 : 1));

  test('replaceSplits updates the parent amount and replaces the subtransactions atomically', async () => {
    const { repo, svc, byName } = await seeded();
    const usd = await svc.createAccount({ name: 'Dollars', type: 'cash', currency: 'USD', startingBalance: 0 });
    const s = await svc.addTransaction({
      accountId: usd.id,
      date: D,
      amount: -1000,
      name: 'Shop',
      splits: [
        { categoryId: byName('Groceries'), amount: -600 },
        { categoryId: byName('Fuel'), amount: -400 },
      ],
    });
    const old = await subsOf(repo, s.id);
    const u = await svc.replaceSplits(s.id, {
      amount: -1500,
      rateMilli: 1_500_000,
      splits: [
        { categoryId: byName('Rent'), amount: -1000 },
        { categoryId: byName('Fuel'), amount: -500 },
      ],
    });
    expect(u).toMatchObject({ id: s.id, kind: 'split', amount: -1500, amountIqd: -22_500, rateMilli: 1_500_000, name: 'Shop', categoryId: null });
    const subs = await subsOf(repo, s.id);
    expect(subs.map((x) => [x.categoryId, x.amount, x.amountIqd])).toEqual([
      [byName('Rent'), -1000, -15_000],
      [byName('Fuel'), -500, -7_500],
    ]);
    for (const o of old) expect(await repo.get('subtransactions', o.id)).toBeNull();
    // Validation happens before any write: a mismatched sum changes nothing.
    await expect(
      svc.replaceSplits(s.id, { amount: -1500, splits: [{ categoryId: byName('Rent'), amount: -1000 }, { categoryId: byName('Fuel'), amount: -1 }] }),
    ).rejects.toThrow(/must equal/);
    expect((await subsOf(repo, s.id)).map((x) => x.amount)).toEqual([-1000, -500]);
    expect((await repo.get<Transaction>('transactions', s.id))!.amount).toBe(-1500);
  });

  test('replaceSplits turns a normal row into a split; refuses transfers, single rows and reconciled rows unless forced', async () => {
    const { repo, svc, byName } = await seeded();
    const cash = await svc.createAccount({ name: 'Cash', type: 'cash', currency: 'IQD', startingBalance: 0 });
    const card = await svc.createAccount({ name: 'Card', type: 'card', currency: 'IQD', startingBalance: 0 });
    const t = await svc.addTransaction({ accountId: cash.id, date: D, amount: -9000, categoryId: byName('Fuel') });
    const splits = [
      { categoryId: byName('Groceries'), amount: -4000 },
      { categoryId: byName('Fuel'), amount: -5000 },
    ];
    const u = await svc.replaceSplits(t.id, { amount: -9000, splits });
    expect(u).toMatchObject({ kind: 'split', categoryId: null, amountIqd: -9000, rateMilli: 1000 });
    expect((await subsOf(repo, t.id)).map((x) => x.amountIqd)).toEqual([-4000, -5000]);
    await expect(svc.replaceSplits(t.id, { amount: -9000, splits: [splits[0]] .map((x) => ({ ...x, amount: -9000 })) })).rejects.toThrow(/two/);
    const [f] = await svc.addTransfer({ fromAccountId: cash.id, toAccountId: card.id, amount: 1000, date: D });
    await expect(svc.replaceSplits(f.id, { amount: -1000, splits })).rejects.toThrow(/transfer/i);
    await svc.updateTransaction(t.id, { cleared: 'reconciled' });
    await expect(svc.replaceSplits(t.id, { amount: -9000, splits })).rejects.toThrow(/reconciled/);
    await expect(svc.replaceSplits(t.id, { amount: -9000, splits, force: true })).resolves.toMatchObject({ amount: -9000 });
  });

  test('updateTransaction payeeName resolves or creates the payee and learns the category; empty clears it', async () => {
    const { repo, svc, byName } = await seeded();
    const cash = await svc.createAccount({ name: 'Cash', type: 'cash', currency: 'IQD', startingBalance: 0 });
    const t = await svc.addTransaction({ accountId: cash.id, date: D, amount: -7000, payeeName: 'Kiosk' });
    const u = await svc.updateTransaction(t.id, { payeeName: ' Bakery ', categoryId: byName('Groceries') });
    const payees = await repo.list<Payee>('payees');
    const bakery = payees.find((p) => p.name === 'Bakery')!;
    expect(bakery.defaultCategoryId).toBe(byName('Groceries'));
    expect(u.payeeId).toBe(bakery.id);
    expect((await svc.updateTransaction(t.id, { payeeName: 'kiosk' })).payeeId).toBe(payees.find((p) => p.name === 'Kiosk')!.id);
    expect((await svc.updateTransaction(t.id, { payeeName: '' })).payeeId).toBeNull();
  });

  test('reconciling an I owe account adds an uncategorised adjustment (not Ready to Assign)', async () => {
    const { repo, svc } = await seeded();
    const loan = await svc.createAccount({ name: 'Ali loan', type: 'liability', currency: 'IQD', startingBalance: 250_000 });
    const adj = await svc.reconcileAccount(loan.id, -200_000, D);
    expect(adj).toMatchObject({ amount: 50_000, kind: 'adjustment', categoryId: null });
    const cash = await svc.createAccount({ name: 'Cash', type: 'cash', currency: 'IQD', startingBalance: 0 });
    const rta = (await repo.list<Category>('categories', { systemKey: 'rta' }))[0];
    expect(await svc.reconcileAccount(cash.id, 1000, D)).toMatchObject({ categoryId: rta.id });
  });
});

test('updateTransaction treats explicitly undefined fields as unchanged', async () => {
  const { svc } = await seeded();
  const usd = await svc.createAccount({ name: 'Dollars', type: 'cash', currency: 'USD', startingBalance: 0 });
  const t = await svc.addTransaction({ accountId: usd.id, date: D, amount: -100 });
  const u = await svc.updateTransaction(t.id, { amount: -200, rateMilli: undefined, name: undefined });
  expect(u).toMatchObject({ amount: -200, rateMilli: 1_310_000, amountIqd: -2620 });
});

describe('replaceSplits with the ids of the parts', () => {
  const subsOf = async (repo: Repository, id: string) =>
    (await repo.list<Subtransaction>('subtransactions', { transactionId: id })).sort((x, y) => (x.id < y.id ? -1 : 1));
  /** $0.15 in three parts of $0.05: 66 + 66 + 65 of 197 dinars. */
  async function dollars() {
    const w = await seeded();
    const usd = await w.svc.createAccount({ name: 'Dollars', type: 'cash', currency: 'USD', startingBalance: 0 });
    const t = await w.svc.addTransaction({
      accountId: usd.id,
      date: D,
      amount: -15,
      splits: [
        { categoryId: w.byName('Groceries'), amount: -5, name: 'Milk' },
        { categoryId: w.byName('Fuel'), amount: -5 },
        { categoryId: w.byName('Rent'), amount: -5 },
      ],
    });
    const parts = await subsOf(w.repo, t.id);
    return { ...w, t, parts, given: parts.map((p) => ({ id: p.id, categoryId: p.categoryId, amount: p.amount, name: p.name })) };
  }

  test('a changed note writes that part alone; the others keep their row', async () => {
    const { repo, svc, t, parts, given } = await dollars();
    await svc.replaceSplits(t.id, { amount: -15, splits: [given[0], { ...given[1], name: 'Diesel' }, given[2]] });
    const now = await subsOf(repo, t.id);
    expect(now[0]).toEqual(parts[0]);
    expect(now[1]).toMatchObject({ id: parts[1].id, name: 'Diesel', amount: -5, amountIqd: -66 });
    expect(now[2]).toEqual(parts[2]);
  });

  test('dinar values from another device stay while the money is the same, and are made anew when it changes', async () => {
    const { repo, svc, t, parts, given, byName } = await dollars();
    // Another version put the rounding on the first part.
    const { budgetId: _b, updatedAt: _u, deleted: _d, ...first } = parts[0];
    const { budgetId: _b2, updatedAt: _u2, deleted: _d2, ...last } = parts[2];
    await repo.upsert<Subtransaction>('subtransactions', { ...first, amountIqd: -65 });
    await repo.upsert<Subtransaction>('subtransactions', { ...last, amountIqd: -66 });
    await svc.replaceSplits(t.id, { amount: -15, splits: [given[0], { ...given[1], categoryId: byName('Rent') }, given[2]] });
    expect((await subsOf(repo, t.id)).map((x) => x.amountIqd)).toEqual([-65, -66, -66]);
    const u = await svc.replaceSplits(t.id, { amount: -15, rateMilli: 1_500_000, splits: given });
    const now = await subsOf(repo, t.id);
    expect(now.map((x) => x.id)).toEqual(parts.map((x) => x.id));
    expect(now.reduce((sum, x) => sum + x.amountIqd, 0)).toBe(u.amountIqd);
    expect(u.amountIqd).toBe(-225);
  });

  test('the same id twice is refused, and nothing is written', async () => {
    const { repo, svc, t, parts, given } = await dollars();
    await expect(svc.replaceSplits(t.id, { amount: -15, splits: [given[0], given[0], given[2]] })).rejects.toThrow(/twice/);
    expect(await subsOf(repo, t.id)).toEqual(parts);
  });

  test('a part that is left out is deleted, a new one comes last, and one deleted meanwhile is written anew', async () => {
    const { repo, svc, t, parts, given, byName } = await dollars();
    await repo.softDelete('subtransactions', parts[2].id);
    await svc.replaceSplits(t.id, { amount: -15, splits: [given[1], given[2], { categoryId: byName('Groceries'), amount: -5 }] });
    const now = await subsOf(repo, t.id);
    expect(now.map((x) => [x.categoryId, x.amount])).toEqual([
      [byName('Fuel'), -5],
      [byName('Rent'), -5],
      [byName('Groceries'), -5],
    ]);
    expect(now[0].id).toBe(parts[1].id);
    expect(now[1].id).not.toBe(parts[2].id);
    expect(await repo.get('subtransactions', parts[0].id)).toBeNull();
    expect(now.reduce((sum, x) => sum + x.amountIqd, 0)).toBe(-197);
  });
});

describe('fix round 1 (task 15)', () => {
  test('replaceSplits applies date, time, name and payee in the same write', async () => {
    const { repo, svc, byName } = await seeded();
    const cash = await svc.createAccount({ name: 'Cash', type: 'cash', currency: 'IQD', startingBalance: 0 });
    const s = await svc.addTransaction({
      accountId: cash.id, date: D, amount: -9000,
      splits: [{ categoryId: byName('Groceries'), amount: -4000 }, { categoryId: byName('Fuel'), amount: -5000 }],
    });
    const u = await svc.replaceSplits(s.id, {
      amount: -10000,
      splits: [{ categoryId: byName('Groceries'), amount: -5000 }, { categoryId: byName('Fuel'), amount: -5000 }],
      date: '2026-12-01', time: '09:30', name: 'Weekly shop', payeeName: 'Carrefour',
    });
    const carrefour = (await repo.list<Payee>('payees'))[0];
    expect(carrefour).toMatchObject({ name: 'Carrefour', defaultCategoryId: null });
    expect(u).toMatchObject({ amount: -10000, date: '2026-12-01', time: '09:30', name: 'Weekly shop', payeeId: carrefour.id });
    await expect(svc.replaceSplits(s.id, { amount: -10000, splits: [], date: 'bad' })).rejects.toThrow();
  });

  test('updateTransaction payeeName learns only an explicitly changed category', async () => {
    const { repo, svc, byName } = await seeded();
    const cash = await svc.createAccount({ name: 'Cash', type: 'cash', currency: 'IQD', startingBalance: 0 });
    await svc.addTransaction({ accountId: cash.id, date: D, amount: -1, payeeName: 'Carrefour', categoryId: byName('Groceries') });
    const t = await svc.addTransaction({ accountId: cash.id, date: D, amount: -7000, payeeName: 'Kiosk', categoryId: byName('Fuel') });
    await svc.updateTransaction(t.id, { payeeName: 'Carrefour' });
    const carrefour = (await repo.list<Payee>('payees')).find((p) => p.name === 'Carrefour')!;
    expect(carrefour.defaultCategoryId).toBe(byName('Groceries'));
    expect((await repo.get<Transaction>('transactions', t.id))!).toMatchObject({ payeeId: carrefour.id, categoryId: byName('Fuel') });
  });
});

/** Wraps a repository so every call (also those inside transactions) is recorded as "method table". */
function spyRepo(repo: Repository, calls: string[]): Repository {
  const wrap = (r: Repository): Repository => ({
    ...r,
    upsert: (t, row) => (calls.push(`upsert ${t}`), r.upsert(t, row)),
    upsertMany: (t, rows) => (calls.push(`upsertMany ${t}`), r.upsertMany(t, rows)),
    transaction: (fn) => r.transaction((tx) => fn(wrap(tx))),
  });
  return wrap(repo);
}

describe('final review fixes', () => {
  test('M2: a transfer writes both legs and the fee in one upsertMany', async () => {
    const { repo, svc } = await seeded();
    const a = await svc.createAccount({ name: 'Card', type: 'card', currency: 'IQD', startingBalance: 500_000 });
    const b = await svc.createAccount({ name: 'Cash', type: 'cash', currency: 'IQD', startingBalance: 0 });
    const calls: string[] = [];
    const spied = createServices(spyRepo(repo, calls), (c) => RATES[c] as number);
    const rows = await spied.addTransfer({ fromAccountId: a.id, toAccountId: b.id, amount: 250_000, fee: 2_000, date: D });
    expect(rows).toHaveLength(3);
    expect(calls.filter((c) => c.endsWith(' transactions'))).toEqual(['upsertMany transactions']);
    calls.length = 0;
    const edited = await spied.updateTransfer(rows[0].id, { fromAccountId: a.id, toAccountId: b.id, amount: 100_000, date: D });
    expect(edited.map((t) => t.amount)).toEqual([-100_000, 100_000]);
    expect(edited[0].transferPeerId).toBe(edited[1].id);
    expect(calls.filter((c) => c.endsWith(' transactions'))).toEqual(['upsertMany transactions']);
    expect(await balance(repo, b.id)).toBe(100_000);
  });

  test('I6: seeding is idempotent per item and repairs a half-seeded budget', async () => {
    const { repo, svc } = setup();
    const calls: string[] = [];
    const spied = createServices(spyRepo(repo, calls), (c) => RATES[c] as number);
    // A run that died after Bills + Ready to Assign were written (web seeding is not atomic).
    await repo.upsert<CategoryGroup>('category_groups', { id: 'g-bills', name: 'Bills', sort: 0, hidden: false });
    await repo.upsert<Category>('categories', {
      groupId: 'g-bills', name: 'Rent', sort: 0, hidden: false, icon: null, color: null, systemKey: null, target: null,
    });
    await repo.upsert<CategoryGroup>('category_groups', { id: 'g-sys', name: 'System', sort: 1, hidden: true });
    await repo.upsert<Category>('categories', {
      groupId: 'g-sys', name: 'Inflow: Ready to Assign', sort: 0, hidden: true, icon: null, color: null, systemKey: 'rta', target: null,
    });
    await spied.seedBudget('Home', ['Rent', 'Groceries']);
    const groups = await repo.list<CategoryGroup>('category_groups');
    const cats = await repo.list<Category>('categories');
    expect(groups.map((g) => g.name).sort()).toEqual(['Bills', 'Everyday', 'Fees & charges', 'Money owed', 'System']);
    expect(cats.map((c) => c.name).sort()).toEqual(['Bank fees', 'Groceries', 'Inflow: Ready to Assign', 'Rate change', 'Rent']);
    expect(cats.find((c) => c.systemKey === 'fx_rate_change')!.groupId).toBe('g-sys');
    // The missing rows went out in one write per table.
    expect(calls.filter((c) => c.startsWith('upsert'))).toEqual([
      'upsert budgets',
      'upsertMany category_groups',
      'upsertMany categories',
    ]);
    await expect(svc.seedBudget('Home', [])).rejects.toThrow('Budget is already seeded');
    expect(await repo.list('categories')).toHaveLength(5);
  });

  test('I6: repairSystemCategories adds missing bank_fees / fx_rate_change once rta exists', async () => {
    const { repo, svc } = setup();
    expect(await svc.repairSystemCategories()).toBe(false); // not seeded at all: onboarding's job
    await svc.seedBudget('Home', ['Groceries']);
    expect(await svc.repairSystemCategories()).toBe(false); // nothing missing
    const fees = (await repo.list<Category>('categories', { systemKey: 'bank_fees' }))[0];
    const fx = (await repo.list<Category>('categories', { systemKey: 'fx_rate_change' }))[0];
    await repo.softDelete('categories', fees.id);
    await repo.softDelete('categories', fx.id);
    expect(await svc.repairSystemCategories()).toBe(true);
    const keys = (await repo.list<Category>('categories')).map((c) => c.systemKey).filter(Boolean).sort();
    expect(keys).toEqual(['bank_fees', 'fx_rate_change', 'rta']);
    expect((await repo.list<CategoryGroup>('category_groups')).filter((g) => g.name === 'Fees & charges')).toHaveLength(1);
    expect(await repo.list<Category>('categories', { name: 'Groceries' })).toHaveLength(1);
  });

  test('I8: rename, reopen, and delete an account that only has its starting balance', async () => {
    const { repo, svc, byName } = await seeded();
    const a = await svc.createAccount({ name: 'Csah', type: 'cash', currency: 'IQD', startingBalance: 5_000 });
    expect((await svc.updateAccount(a.id, { name: '  Cash ' })).name).toBe('Cash');
    await expect(svc.updateAccount(a.id, { name: ' ' })).rejects.toThrow('Account name is required');
    await svc.closeAccount(a.id);
    expect((await svc.reopenAccount(a.id)).closed).toBe(false);
    await svc.deleteAccount(a.id);
    expect(await repo.get('accounts', a.id)).toBeNull();
    expect(await repo.list('transactions', { accountId: a.id })).toEqual([]); // its starting balance went with it
    const view = computeBudget(
      {
        accounts: await repo.list('accounts'),
        categories: await repo.list('categories'),
        transactions: await repo.list('transactions'),
        subtransactions: [],
        assignments: [],
      },
      today().slice(0, 7),
    );
    expect(view.readyToAssign).toBe(0);
    expect(byName('Groceries')).toBeTruthy();
  });

  test('I2: after a purchase at a custom rate, refreshRates makes accounts value == RTA + Σ available', async () => {
    const { repo, svc, byName } = await seeded();
    const live = (async () => ({ ok: true, json: async () => ({ rates: { USD: 1, IQD: 1310 } }) })) as unknown as typeof fetch;
    await svc.refreshRates({ fetchFn: live });
    const usd = await svc.createAccount({ name: 'USD', type: 'cash', currency: 'USD', startingBalance: 100_00 });
    await svc.addTransaction({ accountId: usd.id, date: today(), amount: -25_00, rateMilli: 1_450_000, categoryId: byName('Groceries') });
    const check = async () => {
      const [accounts, transactions, categories] = await Promise.all([
        repo.list<Account>('accounts'),
        repo.list<Transaction>('transactions'),
        repo.list<Category>('categories'),
      ]);
      const view = computeBudget({ accounts, categories, transactions, subtransactions: [], assignments: [] }, today().slice(0, 7));
      const value = Math.round((75_00 * 1_310_000) / 100_000);
      const plan = view.readyToAssign + Object.values(view.rows).reduce((s, r) => s + r.available, 0);
      return { value, plan };
    };
    const before = await check();
    expect(before.plan).not.toBe(before.value); // booked at 1,450 while the account is valued at 1,310
    await svc.refreshRates({ fetchFn: live }); // fresh: no fetch, but it revalues
    const after = await check();
    expect(after.plan).toBe(after.value);
  });
});

describe('caller-supplied ids', () => {
  test('addTransaction with id uses it as the row id', async () => {
    const { repo, svc } = await seeded();
    const a = await svc.createAccount({ name: 'Cash', type: 'cash', currency: 'IQD', startingBalance: 0 });
    const t = await svc.addTransaction({ id: 'tx-fixed', accountId: a.id, date: D, amount: -500 });
    expect(t.id).toBe('tx-fixed');
    expect(await repo.get<Transaction>('transactions', 'tx-fixed')).toMatchObject({ amount: -500 });
  });

  test('addTransfer with id uses it for the from-side row', async () => {
    const { svc } = await seeded();
    const a = await svc.createAccount({ name: 'Card', type: 'card', currency: 'IQD', startingBalance: 0 });
    const b = await svc.createAccount({ name: 'Cash', type: 'cash', currency: 'IQD', startingBalance: 0 });
    const [from, to] = await svc.addTransfer({ id: 'tr-fixed', fromAccountId: a.id, toAccountId: b.id, amount: 1000, date: D });
    expect(from).toMatchObject({ id: 'tr-fixed', accountId: a.id, amount: -1000, transferPeerId: to.id });
    expect(to.id).not.toBe('tr-fixed');
  });
});

describe('setBalance', () => {
  const ownRows = (repo: any, id: string) => repo.list('transactions', { accountId: id }) as Promise<Transaction[]>;
  const checkInvariant = async (repo: any) => {
    const month = today().slice(0, 7);
    const [accounts, categories, transactions, subtransactions, assignments] = await Promise.all([
      repo.list('accounts'), repo.list('categories'), repo.list('transactions'), repo.list('subtransactions'), repo.list('assignments'),
    ]);
    const v = computeBudget({ accounts, categories, transactions, subtransactions, assignments }, month);
    const on = new Set((accounts as Account[]).filter((a) => a.type !== 'liability').map((a) => a.id));
    const bal = (transactions as Transaction[]).filter((t) => on.has(t.accountId)).reduce((s, t) => s + t.amountIqd, 0);
    expect(bal).toBe(v.readyToAssign + Object.values(v.rows).reduce((s, r) => s + r.available, 0));
    return v;
  };

  test('lower actual takes it from the chosen category; RTA is unchanged', async () => {
    const { repo, svc, byName } = await seeded();
    const cash = await svc.createAccount({ name: 'Cash', type: 'cash', currency: 'IQD', startingBalance: 100_000 });
    await svc.assign(byName('Groceries'), today().slice(0, 7), 0);
    const before = await checkInvariant(repo);
    const adj = await svc.setBalance(cash.id, 90_000, byName('Groceries'), D);
    expect(adj).toMatchObject({ amount: -10_000, amountIqd: -10_000, categoryId: byName('Groceries'), name: 'Balance adjustment', kind: 'adjustment', cleared: 'cleared' });
    const after = await checkInvariant(repo);
    expect(after.readyToAssign).toBe(before.readyToAssign);
    expect(await balance(repo, cash.id)).toBe(90_000);
  });

  test('default category is Ready to Assign; higher actual is positive', async () => {
    const { repo, svc, byName } = await seeded();
    const cash = await svc.createAccount({ name: 'Cash', type: 'cash', currency: 'IQD', startingBalance: 100_000 });
    const adj = await svc.setBalance(cash.id, 130_000, null, today());
    expect(adj).toMatchObject({ amount: 30_000, categoryId: byName('Inflow: Ready to Assign') });
    const v = await checkInvariant(repo);
    expect(v.readyToAssign).toBe(130_000);
  });

  test('same amount writes nothing', async () => {
    const { repo, svc } = await seeded();
    const cash = await svc.createAccount({ name: 'Cash', type: 'cash', currency: 'IQD', startingBalance: 100_000 });
    expect(await svc.setBalance(cash.id, 100_000, null, D)).toBeNull();
    expect(await ownRows(repo, cash.id)).toHaveLength(1);
  });

  test('USD uses the effective rate; a missing rate throws', async () => {
    const { repo, svc } = await seeded();
    const usd = await svc.createAccount({ name: 'Dollars', type: 'cash', currency: 'USD', startingBalance: 10_000 });
    await expect(svc.setBalance(usd.id, 12_000, null, D)).rejects.toThrow('No exchange rate for USD');
    await svc.setManualRate('USD', 1_500_000);
    const adj = await svc.setBalance(usd.id, 12_000, null, D);
    expect(adj).toMatchObject({ amount: 2_000, rateMilli: 1_500_000, amountIqd: 30_000 });
    await checkInvariant(repo);
    await svc.clearManualRate('USD');
    await expect(svc.setBalance(usd.id, 13_000, null, D)).rejects.toThrow('No exchange rate for USD');
  });

  test('liability: null category, budget unaffected', async () => {
    const { repo, svc, byName } = await seeded();
    await svc.createAccount({ name: 'Cash', type: 'cash', currency: 'IQD', startingBalance: 50_000 });
    const loan = await svc.createAccount({ name: 'Ali loan', type: 'liability', currency: 'IQD', startingBalance: 250_000 });
    const before = await checkInvariant(repo);
    const adj = await svc.setBalance(loan.id, -200_000, byName('Groceries'), D);
    expect(adj).toMatchObject({ amount: 50_000, categoryId: null });
    const after = await checkInvariant(repo);
    expect(after.readyToAssign).toBe(before.readyToAssign);
  });

  test('other rows keep their cleared state; unknown or deleted category is refused', async () => {
    const { repo, svc, byName } = await seeded();
    const cash = await svc.createAccount({ name: 'Cash', type: 'cash', currency: 'IQD', startingBalance: 100_000 });
    const u = await svc.addTransaction({ accountId: cash.id, date: D, amount: -1000 });
    await svc.updateTransaction(u.id, { cleared: 'cleared' });
    const rows0 = await ownRows(repo, cash.id);
    await svc.setBalance(cash.id, 50_000, null, D);
    const rows1 = await ownRows(repo, cash.id);
    for (const r of rows0) expect(rows1.find((x) => x.id === r.id)!.cleared).toBe(r.cleared);
    await expect(svc.setBalance(cash.id, 1, 'nope', D)).rejects.toThrow('Category not found');
    await svc.deleteCategory(byName('Fuel'), byName('Rent'));
    await expect(svc.setBalance(cash.id, 1, byName('Fuel'), D)).rejects.toThrow('Category not found');
  });
});

describe('budget settings', () => {
  test('dismissBill uses a deterministic id per budget and key', async () => {
    const { repo, svc } = await seeded();
    await svc.dismissBill('month|IQD|p:pE');
    await svc.dismissBill('month|IQD|p:pE');
    const rows = await repo.list<BudgetSetting>('budget_settings');
    expect(rows).toHaveLength(1);
    const [row] = rows;
    expect(row).toMatchObject({ key: 'bill-dismissed:month|IQD|p:pE', value: '1' });
    expect(row.id).toBe(budgetSettingId(row.budgetId, row.key));
    await svc.dismissBill('week|USD|n:gym');
    expect(await repo.list<BudgetSetting>('budget_settings')).toHaveLength(2);
  });

  test('setBudgetSetting overwrites the value of the same key', async () => {
    const { repo, svc } = await seeded();
    await svc.setBudgetSetting('k', 'a');
    const saved = await svc.setBudgetSetting('k', 'b');
    expect(saved).toMatchObject({ key: 'k', value: 'b' });
    expect(await repo.list<BudgetSetting>('budget_settings')).toEqual([saved]);
  });
});

describe('captured rows', () => {
  async function accounts() {
    const ctx = await seeded();
    const card = await ctx.svc.createAccount({ name: 'Card', type: 'card', currency: 'IQD', startingBalance: 0 });
    const wallet = await ctx.svc.createAccount({ name: 'Wallet', type: 'wallet', currency: 'IQD', startingBalance: 0 });
    return { ...ctx, card, wallet };
  }

  test('an automatic captured row is marked, unapproved, and never changes the payee\'s default category', async () => {
    const { svc, repo, card, byName } = await accounts();
    const input = { accountId: card.id, date: D, amount: -5_000, payeeName: 'Hiwa Market' };
    await svc.addTransaction({ ...input, categoryId: byName('Groceries') });
    const auto = await svc.addTransaction({ ...input, categoryId: byName('Fuel'), categorySource: 'captured', approved: false });
    expect(auto).toMatchObject({ categorySource: 'captured', approved: false, categoryId: byName('Fuel') });
    expect(await repo.list<Payee>('payees')).toMatchObject([{ name: 'Hiwa Market', defaultCategoryId: byName('Groceries') }]);
    // Saved by the owner, it teaches the payee like any other row.
    const saved = await svc.addTransaction({ ...input, categoryId: byName('Fuel'), categorySource: 'captured' });
    expect(saved).toMatchObject({ categorySource: 'captured', approved: true });
    expect(await repo.list<Payee>('payees')).toMatchObject([{ defaultCategoryId: byName('Fuel') }]);
  });

  test('categorySource is manual by default, and addTransfer marks both legs', async () => {
    const { svc, card, wallet } = await accounts();
    const move = { fromAccountId: card.id, toAccountId: wallet.id, amount: 5_000, date: D };
    expect((await svc.addTransfer(move)).map((r) => r.categorySource)).toEqual(['manual', 'manual']);
    const rows = await svc.addTransfer({ ...move, categorySource: 'captured', approved: false });
    expect(rows.map((r) => [r.categorySource, r.approved])).toEqual([['captured', false], ['captured', false]]);
  });

  test('updateTransfer keeps the mark of a captured move', async () => {
    const { svc, card, wallet } = await accounts();
    const move = { fromAccountId: card.id, toAccountId: wallet.id, amount: 5_000, date: D };
    const [from] = await svc.addTransfer({ ...move, categorySource: 'captured', approved: false });
    const rows = await svc.updateTransfer(from.id, { ...move, date: '2026-12-01' });
    expect(rows.map((r) => [r.categorySource, r.approved, r.date])).toEqual([['captured', false, '2026-12-01'], ['captured', false, '2026-12-01']]);
    const [typed] = await svc.addTransfer(move);
    expect((await svc.updateTransfer(typed.id, move)).map((r) => r.categorySource)).toEqual(['manual', 'manual']);
  });

  test('replaceWithTransfer deletes the row and writes the pair in one change', async () => {
    const { svc, repo, card, wallet } = await accounts();
    const t = await svc.addTransaction({ accountId: card.id, date: D, amount: -5_000 });
    const seen = jest.fn();
    repo.onChange(seen);
    const [from, to] = await svc.replaceWithTransfer(t.id, { fromAccountId: card.id, toAccountId: wallet.id, amount: 5_000, date: D });
    expect(seen.mock.calls).toEqual([['transactions']]);
    expect(from).toMatchObject({ accountId: card.id, amount: -5_000, kind: 'transfer', transferPeerId: to.id });
    expect(to).toMatchObject({ accountId: wallet.id, amount: 5_000, kind: 'transfer', transferPeerId: from.id });
    expect(await repo.get('transactions', t.id)).toBeNull();
    expect([await balance(repo, card.id), await balance(repo, wallet.id)]).toEqual([-5_000, 5_000]);
  });

  test('replaceWithTransfer changes nothing when the transfer is invalid', async () => {
    const { svc, repo, card } = await accounts();
    const t = await svc.addTransaction({ accountId: card.id, date: D, amount: -5_000 });
    const to = { fromAccountId: card.id, toAccountId: 'missing', amount: 5_000, date: D };
    await expect(svc.replaceWithTransfer(t.id, to)).rejects.toThrow('Account not found');
    expect(await repo.list('transactions', { accountId: card.id })).toEqual([t]);
  });

  test('replaceWithTransfer takes only a live, plain, unreconciled row', async () => {
    const { svc, repo, card, wallet, byName } = await accounts();
    const input = { fromAccountId: card.id, toAccountId: wallet.id, amount: 5_000, date: D };
    const plain = { accountId: card.id, date: D, amount: -5_000 };
    const [leg] = await svc.addTransfer(input);
    const split = await svc.addTransaction({ ...plain, splits: [{ categoryId: byName('Fuel'), amount: -2_000 }, { categoryId: byName('Rent'), amount: -3_000 }] });
    for (const id of [leg.id, split.id])
      await expect(svc.replaceWithTransfer(id, input)).rejects.toThrow('Only a plain transaction can become a transfer');
    const reconciled = await svc.addTransaction(plain);
    await svc.updateTransaction(reconciled.id, { cleared: 'reconciled' });
    await expect(svc.replaceWithTransfer(reconciled.id, input)).rejects.toThrow('This transaction is reconciled');
    const gone = await svc.addTransaction(plain);
    await svc.deleteTransaction(gone.id);
    await expect(svc.replaceWithTransfer(gone.id, input)).rejects.toThrow('Transaction not found');
    expect(await repo.list('transactions')).toHaveLength(4);
  });

  test('inTransaction: several writes stand or fall together', async () => {
    const { svc, repo, card, wallet } = await accounts();
    const plain = { accountId: card.id, date: D, amount: -5_000 };
    const seen = jest.fn();
    repo.onChange(seen);
    const failed = svc.inTransaction(async (_tx, write) => {
      await write.addTransaction({ ...plain, payeeName: 'New Shop' });
      throw new Error('stop');
    });
    await expect(failed).rejects.toThrow('stop');
    expect(await repo.list('transactions')).toEqual([]);
    expect(await repo.list('payees')).toEqual([]);
    expect(seen).not.toHaveBeenCalled();
    const id = await svc.inTransaction(async (tx, write) => {
      const t = await write.addTransaction(plain);
      await write.addTransfer({ fromAccountId: card.id, toAccountId: wallet.id, amount: 1_000, date: D });
      await write.deleteTransaction(t.id);
      expect(await tx.list('transactions')).toHaveLength(2);
      return t.id;
    });
    expect(await repo.get('transactions', id)).toBeNull();
    expect(seen.mock.calls).toEqual([['transactions']]);
  });
});

describe('writes that are cut off on the web', () => {
  /** Without transactions, as on the web. Write number `at` fails: before it reached the server, or after (its answer is lost). */
  function web(repo: Repository) {
    const cut = { at: Infinity, isWritten: false, n: 0 };
    const write = <A extends unknown[], R>(fn: (...a: A) => Promise<R>) => async (...a: A) => {
      const isCut = ++cut.n === cut.at;
      if (isCut && !cut.isWritten) throw new Error('no answer');
      const r = await fn(...a);
      if (isCut) throw new Error('no answer');
      return r;
    };
    const self: Repository = {
      ...repo,
      upsert: write(repo.upsert as any) as any,
      upsertMany: write(repo.upsertMany as any) as any,
      softDelete: write(repo.softDelete),
      softDeleteMany: write(repo.softDeleteMany),
      transaction: (fn) => fn(self),
      isPiecemeal: true,
    };
    return { self, cut };
  }
  const cuts = [1, 2, 3, 4, 5, 6].flatMap((n) => [[n, false], [n, true]] as const);

  async function world(at: number, isWritten: boolean) {
    const { repo } = await seeded();
    const { self, cut } = web(repo);
    const s = createServices(self, (c) => RATES[c]!);
    const usd = await s.createAccount({ name: 'Dollars', type: 'cash', currency: 'USD', startingBalance: 0 });
    const [a, b] = (await repo.list<Category>('categories')).filter((c) => !c.systemKey).map((c) => c.id);
    const row = { accountId: usd.id, date: D, amount: -1000, categoryId: a };
    const splits = [{ categoryId: a, amount: -400 }, { categoryId: b, amount: -600 }];
    const parts = async (id: string) => (await repo.list<Subtransaction>('subtransactions', { transactionId: id })).sort((x, y) => (x.id < y.id ? -1 : 1));
    const get = async (id: string) => (await repo.get<Transaction>('transactions', id))!;
    /** Fails or not, depending on how many writes it has; a split is never without its parts. */
    const cutOff = async (work: () => Promise<unknown>) => {
      Object.assign(cut, { at, isWritten, n: 0 });
      await work().catch((e) => expect(e.message).toBe('no answer'));
      cut.at = Infinity;
      for (const t of await repo.list<Transaction>('transactions')) if (t.kind === 'split') expect((await parts(t.id)).length).toBeGreaterThanOrEqual(2);
    };
    return { s, repo, row, splits, parts, get, cutOff, a, b };
  }

  test.each(cuts)('splitting a payment, write %i (written: %s): again, or not split after all', async (at, isWritten) => {
    for (const again of ['split', 'unsplit'] as const) {
      const w = await world(at, isWritten);
      const { id } = await w.s.addTransaction(w.row);
      await w.cutOff(() => w.s.replaceSplits(id, { amount: -1000, splits: w.splits, rateMilli: 1_400_000 }));
      if (again === 'split') {
        await w.s.replaceSplits(id, { amount: -1000, splits: w.splits, rateMilli: 1_400_000 });
        expect(await w.get(id)).toMatchObject({ kind: 'split', categoryId: null, amountIqd: -14_000 });
        expect((await w.parts(id)).map((p) => [p.categoryId, p.amountIqd])).toEqual([[w.a, -5_600], [w.b, -8_400]]);
      } else {
        await w.s.updateTransaction(id, { amount: -1000, categoryId: w.a, rateMilli: 1_310_000, isUnsplit: true });
        expect(await w.get(id)).toMatchObject({ kind: 'normal', categoryId: w.a, rateMilli: 1_310_000, amountIqd: -13_100 });
        expect(await w.parts(id)).toEqual([]);
      }
    }
  });

  test.each(cuts)("another set of parts, write %i (written: %s): never without parts, and a repeat leaves only the new ones", async (at, isWritten) => {
    const w = await world(at, isWritten);
    const { id } = await w.s.addTransaction({ ...w.row, categoryId: null, splits: w.splits });
    const next = { amount: -1000, splits: [{ categoryId: w.b, amount: -300 }, { categoryId: w.a, amount: -700 }] };
    await w.cutOff(() => w.s.replaceSplits(id, next));
    await w.s.replaceSplits(id, next);
    expect((await w.parts(id)).map((p) => p.amount)).toEqual([-300, -700]);
  });

  test.each(cuts)('a new split payment, write %i (written: %s): the same id again gives one payment with its parts once', async (at, isWritten) => {
    const w = await world(at, isWritten);
    const input = { ...w.row, id: '01900000-0000-7000-8000-000000000001', categoryId: null, splits: w.splits };
    const before = (await w.repo.list('transactions')).length;
    await w.cutOff(() => w.s.addTransaction(input));
    await w.s.addTransaction(input);
    expect(await w.repo.list('transactions')).toHaveLength(before + 1);
    expect((await w.parts(input.id)).map((p) => p.amount)).toEqual([-400, -600]);
  });
});
