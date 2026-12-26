/**
 * @jest-environment node
 */
import { editable } from '../../src/data/serviceUtils';
import type { Account, BudgetSetting, Category, Payee, Subtransaction, Transaction } from '../../src/domain/types';
import { addPerson, writeLoan } from '../../src/features/transactions/loan';
import { BUDGET } from '../support/fullBudget';
import { contentOf, type PgServer, pgServer, phone } from '../support/pgServer';
import { D, photo, PLACES, type Place, world } from '../support/world';

type World = Awaited<ReturnType<typeof world>>;
const rowsOf = (w: World) => w.inner.list<Transaction>('transactions');

/** Every kind of payment, in one budget. */
async function mixed(place: Place) {
  const w = await world(place);
  const { s, r, cat, cash, card, usd, ali } = w;
  const start = (await rowsOf(w))[0]; // an account's starting balance
  const plain = await s.addTransaction({ accountId: cash.id, date: D, amount: -7_000, payeeName: 'Corner shop' });
  const known = await s.addTransaction({ accountId: usd.id, date: D, amount: -12_50, payeeName: 'Mall', categoryId: cat('Rent'), rateMilli: 1_333_337 });
  const income = await s.addTransaction({ accountId: card.id, date: D, amount: 900_000, categoryId: cat('rta') });
  const captured = await s.addTransaction({ accountId: card.id, date: D, amount: -3_000, payeeName: 'Corner shop', approved: false, categorySource: 'captured' });
  const split = await s.addTransaction({ accountId: cash.id, date: D, amount: -300, splits: [{ categoryId: cat('Fuel'), amount: -100 }, { categoryId: cat('Rent'), amount: -200 }] });
  for (const n of [1, 2]) await r.addReceipt(photo(n, split.id));
  await r.addReceipt(photo(3, plain.id));
  const [out, back, fee] = await s.addTransfer({ fromAccountId: cash.id, toAccountId: usd.id, amount: 131_000, receivedAmount: 100_00, fee: 500, date: D });
  const sara = await addPerson(w.repo, s, 'lent', 'Sara', 'IQD');
  const received = (_f: Account, _t: Account, amount: number) => amount;
  const lent = await writeLoan(w.repo, s, { kind: 'lent', amount: 5_000, accountId: cash.id, personId: sara, date: D, received });
  const paid = await writeLoan(w.repo, s, { kind: 'paidBack', amount: 6_000, accountId: cash.id, personId: ali.id, categoryId: cat('Fuel'), date: D, received });
  const plan = await s.createSchedule({ accountId: cash.id, categoryId: cat('Rent'), amount: -15_000, rule: { freq: 'month', every: 1 }, startDate: D, remind: false }, D);
  await s.autoEnterDue(D);
  const scheduled = (await rowsOf(w)).find((t) => t.scheduleId === plan.id)!;
  const reconciled = await s.addTransaction({ accountId: cash.id, date: D, amount: -450, categoryId: cat('Rent') });
  await s.updateTransaction(reconciled.id, { cleared: 'reconciled' });
  const [locked, lockedPeer] = await s.addTransfer({ fromAccountId: cash.id, toAccountId: card.id, amount: 800, date: D });
  await s.updateTransaction(lockedPeer.id, { cleared: 'reconciled' });
  const offBudget = await s.addTransaction({ accountId: ali.id, date: D, amount: -90 });
  const empty = await s.addTransaction({ accountId: cash.id, date: D, amount: 0 });
  const ids = (await rowsOf(w)).map((t) => t.id);
  return { ...w, ids, start, plain, known, income, captured, split, out, back, fee, lent, paid, scheduled, reconciled, locked, lockedPeer, offBudget, empty };
}

/** The same through the single services, one after the other: what many at once must come to. */
const single = (w: World, ids: string[]) => ({
  async delete() {
    for (const id of ids) if (await w.inner.get('transactions', id)) await w.s.deleteTransaction(id);
  },
  async recategorise(categoryId: string) {
    for (const id of ids) {
      const t = (await w.inner.get<Transaction>('transactions', id))!;
      const payeeName = (t.payeeId && (await w.inner.get<Payee>('payees', t.payeeId))?.name) || '';
      await w.s.updateTransaction(id, { categoryId: t.categoryId === categoryId ? undefined : categoryId, payeeName, force: t.cleared === 'reconciled' });
      if (!t.approved) await w.s.approveTransaction(id);
    }
  },
});

describe.each(PLACES)('many at once, with every kind of payment: %s', (place) => {
  test('Delete does what the single form does, leaves the reconciled ones and corrections, and Undo brings all of it back', async () => {
    const w = await mixed(place);
    const before = await w.all();
    const done = await w.s.deleteMany(w.ids);
    const now = await w.all();
    // 4 starting balances and the reconciled ones stay; both halves of a transfer were chosen, and count once.
    expect(now.rows.transactions.map((t) => t.id).sort()).toEqual(
      [...before.rows.transactions.filter((t) => t.kind === 'adjustment').map((t) => t.id), w.reconciled.id, w.locked.id, w.lockedPeer.id].sort(),
    );
    expect(done.length).toBe(before.rows.transactions.length - now.rows.transactions.length - 2);
    expect([now.rows.subtransactions, now.rows.budget_settings]).toEqual([[], []]);
    await w.s.undoDeletions(done).then((r) => expect(r).toEqual({ back: done.length, cant: [] }));
    expect(await w.all()).toEqual(before);

    await single(w, w.ids.filter((id) => !now.rows.transactions.some((t) => t.id === id))).delete();
    expect(await w.all()).toEqual(now);
  });

  test('one half of a transfer takes the other, and its fee stays', async () => {
    const w = await mixed(place);
    const done = await w.s.deleteMany([w.back.id, w.locked.id]);
    expect(done.length).toBe(1);
    const left = (await rowsOf(w)).map((t) => t.id);
    expect([w.out, w.back, w.fee, w.locked, w.lockedPeer].map((t) => left.includes(t.id))).toEqual([false, false, true, true, true]);
  });

  test('Category does what the single form does, teaches the payees, approves, and Undo gives each row back as it was', async () => {
    const w = await mixed(place);
    const fuel = w.cat('Fuel');
    const before = await w.all();
    const done = await w.s.changeCategory(w.ids, fuel);
    const changed = [w.plain, w.known, w.income, w.captured, w.fee, w.scheduled, w.reconciled, w.offBudget];
    expect(done.rows).toHaveLength(changed.length);
    const now = await w.all();
    const is = (id: string) => now.rows.transactions.find((t) => t.id === id)!;
    for (const t of changed) expect(is(t.id)).toMatchObject({ categoryId: fuel, categorySource: 'manual', approved: true, amount: t.amount, cleared: is(t.id).cleared });
    for (const t of before.rows.transactions) if (!changed.some((c) => c.id === t.id)) expect(is(t.id)).toEqual(t);
    expect(is(w.reconciled.id).cleared).toBe('reconciled');
    expect(now.rows.payees.map((p) => p.defaultCategoryId)).toEqual([fuel, fuel]);
    expect(now.balances).toEqual(before.balances);
    expect(await w.s.undoCategoryChange(done)).toEqual({ back: changed.length, cant: [] });
    expect(await w.all()).toEqual(before);

    await single(w, changed.map((t) => t.id)).recategorise(fuel);
    expect(await w.all()).toEqual(now);
  });

  test('what has the category already is only approved, teaches nothing, and is not counted when nothing changes', async () => {
    const w = await mixed(place);
    const rent = w.cat('Rent');
    const mall = (await w.repo.list<Payee>('payees')).find((p) => p.name === 'Mall')!;
    await w.repo.upsert<Payee>('payees', { ...editable(mall), defaultCategoryId: null });
    const guessed = await w.s.addTransaction({ accountId: w.cash.id, date: D, amount: -60, payeeName: 'Mall', categoryId: rent, approved: false, categorySource: 'captured' });
    const before = await w.all();
    const done = await w.s.changeCategory([w.known.id, w.scheduled.id, guessed.id], rent);
    expect(done.rows.length).toBe(1);
    expect(await w.repo.get<Transaction>('transactions', guessed.id)).toMatchObject({ approved: true, categoryId: rent, categorySource: 'captured' });
    expect((await w.repo.get<Payee>('payees', mall.id))!.defaultCategoryId).toBeNull();
    await w.s.undoCategoryChange(done);
    expect(await w.all()).toEqual(before);
    expect((await w.s.changeCategory([w.known.id], rent)).rows).toEqual([]);
    expect(await w.all()).toEqual(before);
  });

  test('Ready to Assign is for income only; a category that is gone, and Rate change, are refused', async () => {
    const w = await mixed(place);
    const done = await w.s.changeCategory([w.plain.id, w.income.id, (await w.s.addTransaction({ accountId: w.cash.id, date: D, amount: 40 })).id], w.cat('rta'));
    expect(done.rows.length).toBe(1);
    expect((await w.repo.get<Transaction>('transactions', w.plain.id))!.categoryId).toBeNull();
    await expect(w.s.changeCategory([w.plain.id], w.cat('fx_rate_change'))).rejects.toThrow('Rate change');
    await w.repo.softDelete('categories', w.cat('Rent'));
    await expect(w.s.changeCategory([w.plain.id], w.cat('Rent'))).rejects.toThrow('Category not found');
  });

  test('nothing to do, and rows that are gone by now', async () => {
    const w = await mixed(place);
    await w.s.deleteTransaction(w.plain.id);
    const before = await w.all();
    for (const ids of [[], [w.plain.id], [w.reconciled.id, w.start.id]]) expect(await w.s.deleteMany(ids)).toEqual([]);
    for (const ids of [[], [w.plain.id], [w.split.id, w.out.id, w.lent.id, w.empty.id]]) expect(await w.s.changeCategory(ids, w.cat('Fuel'))).toMatchObject({ rows: [], payees: [] });
    expect(await w.all()).toEqual(before);
  });

  test('Undo of a deletion: those that can come back do, whole, and it says how many can\'t and why', async () => {
    const w = await mixed(place);
    const spare = await w.s.createAccount({ name: 'Spare', type: 'cash', currency: 'IQD', startingBalance: 0 });
    const [half] = await w.s.addTransfer({ fromAccountId: w.cash.id, toAccountId: spare.id, amount: 70, date: D });
    const inSpare = await w.s.addTransaction({ accountId: spare.id, date: D, amount: -70 });
    const done = await w.s.deleteMany([w.plain.id, half.id, inSpare.id, w.split.id, w.out.id, w.captured.id]);
    expect(done.length).toBe(6);
    await w.repo.upsert<Account>('accounts', { ...editable((await w.repo.get<Account>('accounts', spare.id))!), closed: true });
    // Another device brought one back with other money.
    await w.repo.upsert<Transaction>('transactions', { ...editable(w.captured), amount: -3_500, amountIqd: -3_500 });
    const r = await w.s.undoDeletions(done);
    expect(r).toEqual({ back: 3, cant: [{ why: 'Spare is closed now.', count: 2 }, { why: 'changed meanwhile.', count: 1 }] });
    const live = await rowsOf(w);
    expect([half.id, half.transferPeerId, inSpare.id].map((id) => live.some((t) => t.id === id))).toEqual([false, false, false]);
    expect([w.out.id, w.back.id, w.plain.id, w.split.id].map((id) => live.some((t) => t.id === id))).toEqual([true, true, true, true]);
    expect(await w.inner.list<Subtransaction>('subtransactions', { transactionId: w.split.id })).toHaveLength(2);
    expect(live.find((t) => t.id === w.captured.id)!.amount).toBe(-3_500);
    expect(await w.inner.list<BudgetSetting>('budget_settings')).toHaveLength(3);
  });

  test('Undo of a category: what another device wrote since then stays', async () => {
    const w = await mixed(place);
    const [fuel, rent, groceries] = ['Fuel', 'Rent', 'Groceries'].map(w.cat);
    const travel = (await w.s.addTransaction({ accountId: w.cash.id, date: D, amount: -5, categoryId: groceries })).id;
    const done = await w.s.changeCategory([w.plain.id, w.known.id, w.captured.id, w.income.id, travel], fuel);
    const patch = async (id: string, over: Partial<Transaction>) => w.repo.upsert<Transaction>('transactions', { ...editable((await w.repo.get<Transaction>('transactions', id))!), ...over });
    await patch(w.plain.id, { categoryId: rent });
    await patch(w.captured.id, { name: 'from there' });
    await w.s.deleteTransaction(w.income.id);
    await w.repo.softDelete('categories', groceries);
    const shop = (await w.repo.list<Payee>('payees')).find((p) => p.name === 'Corner shop')!;
    await w.repo.upsert<Payee>('payees', { ...editable(shop), defaultCategoryId: rent });
    expect(await w.s.undoCategoryChange(done)).toEqual({
      back: 2,
      cant: [{ why: 'changed meanwhile.', count: 1 }, { why: 'deleted meanwhile.', count: 1 }, { why: 'their category Groceries was deleted.', count: 1 }],
    });
    const get = (id: string) => w.repo.get<Transaction>('transactions', id);
    expect(await get(w.plain.id)).toMatchObject({ categoryId: rent });
    expect(await get(w.captured.id)).toMatchObject({ categoryId: null, categorySource: 'captured', approved: false, name: 'from there' });
    expect(await get(w.known.id)).toMatchObject({ categoryId: rent });
    expect(await get(travel)).toMatchObject({ categoryId: fuel });
    expect((await w.repo.get<Payee>('payees', shop.id))!.defaultCategoryId).toBe(rent);
    const once = await w.all();
    await w.s.undoCategoryChange(done); // again
    expect(await w.all()).toEqual(once);
  });
});

test('on the phone a failure in the middle leaves all as it was', async () => {
  const w = await mixed('phone');
  const before = await w.all();
  const { s } = w;
  const breaking = async (table: string, run: () => Promise<unknown>) => {
    const sqlite = w.db!.$client;
    sqlite.exec(`create trigger broken before update on ${table} begin select raise(abort, 'disk'); end`);
    await expect(run()).rejects.toThrow();
    sqlite.exec('drop trigger broken');
    expect(await w.all()).toEqual(before);
  };
  await breaking('subtransactions', () => s.deleteMany(w.ids)); // after the payments
  await breaking('budget_settings', () => s.deleteMany(w.ids)); // last
  await breaking('transactions', () => s.changeCategory(w.ids, w.cat('Fuel'))); // after the payees
});

describe('with the server', () => {
  let server: PgServer;
  beforeAll(async () => void (server = await pgServer()), 60_000);
  beforeEach(() => server.restart(), 20_000);
  afterAll(() => server.close());

  test('500 rows changed, deleted and brought back reach the other device, in pushes of 200 at most', async () => {
    const mine = await phone(server, BUDGET);
    await mine.services.seedBudget('Home', ['Groceries', 'Fuel']);
    const a = await mine.services.createAccount({ name: 'Cash', type: 'cash', currency: 'IQD', startingBalance: 0 });
    const fuel = (await mine.repo.list<Category>('categories')).find((c) => c.name === 'Fuel')!.id;
    const rows = await mine.repo.upsertMany<Transaction>('transactions', Array.from({ length: 500 }, (_, i) => ({ accountId: a.id, date: D, amount: -1 - i, amountIqd: -1 - i }) as Transaction));
    const other = await phone(server, BUDGET);
    const ids = rows.map((t) => t.id);
    const same = async () => {
      server.net.reset();
      await mine.sync();
      await other.sync();
      expect(Math.max(0, ...server.net.pushes.map((p) => p.rows.length))).toBeLessThanOrEqual(200);
      const content = await contentOf((t) => mine.repo.list(t));
      expect(await contentOf((t) => other.repo.list(t))).toEqual(content);
      expect(await contentOf((t) => server.rows(t))).toEqual(content);
      return content;
    };
    const before = await same();
    const change = await mine.services.changeCategory(ids, fuel);
    expect((await same()).transactions.every((t) => t.categoryId === fuel)).toBe(true);
    await mine.services.undoCategoryChange(change);
    expect(await same()).toEqual(before);
    const deletion = await mine.services.deleteMany(ids);
    expect((await same()).transactions).toEqual([]);
    await mine.services.undoDeletions(deletion);
    expect(await same()).toEqual(before);
  }, 60_000);
});
