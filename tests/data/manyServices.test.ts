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
      const payeeName = (await w.inner.get<Payee>('payees', t.payeeId ?? ''))?.name ?? '';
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
    expect(done).toMatchObject({ failed: null });
    // 4 starting balances and the reconciled ones stay; both halves of a transfer were chosen, and count once.
    expect(now.rows.transactions.map((t) => t.id).sort()).toEqual(
      [...before.rows.transactions.filter((t) => t.kind === 'adjustment').map((t) => t.id), w.reconciled.id, w.locked.id, w.lockedPeer.id].sort(),
    );
    expect(done.count).toBe(before.rows.transactions.length - now.rows.transactions.length - 2);
    expect([now.rows.subtransactions, now.rows.budget_settings]).toEqual([[], []]);
    await w.s.undoDeletions(done.undo!).then((r) => expect(r).toEqual({ back: done.count, cant: [] }));
    expect(await w.all()).toEqual(before);

    await single(w, w.ids.filter((id) => !now.rows.transactions.some((t) => t.id === id))).delete();
    expect(await w.all()).toEqual(now);
  });

  test('one half of a transfer takes the other, and its fee stays', async () => {
    const w = await mixed(place);
    const done = await w.s.deleteMany([w.back.id, w.locked.id]);
    expect(done.count).toBe(1);
    const left = (await rowsOf(w)).map((t) => t.id);
    expect([w.out, w.back, w.fee, w.locked, w.lockedPeer].map((t) => left.includes(t.id))).toEqual([false, false, true, true, true]);
  });

  test('Category does what the single form does, teaches the payees, approves, and Undo gives each row back as it was', async () => {
    const w = await mixed(place);
    const fuel = w.cat('Fuel');
    const before = await w.all();
    const done = await w.s.changeCategory(w.ids, fuel);
    const changed = [w.plain, w.known, w.income, w.captured, w.fee, w.scheduled, w.reconciled, w.offBudget];
    expect(done).toMatchObject({ count: changed.length, failed: null });
    const now = await w.all();
    const is = (id: string) => now.rows.transactions.find((t) => t.id === id)!;
    for (const t of changed) expect(is(t.id)).toMatchObject({ categoryId: fuel, categorySource: 'manual', approved: true, amount: t.amount, cleared: is(t.id).cleared });
    for (const t of before.rows.transactions) if (!changed.some((c) => c.id === t.id)) expect(is(t.id)).toEqual(t);
    expect(is(w.reconciled.id).cleared).toBe('reconciled');
    expect(now.rows.payees.map((p) => p.defaultCategoryId)).toEqual([fuel, fuel]);
    expect(now.balances).toEqual(before.balances);
    expect(await w.s.undoCategoryChange(done.undo!)).toEqual({ back: changed.length, cant: [] });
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
    expect(done.count).toBe(1);
    expect(await w.repo.get<Transaction>('transactions', guessed.id)).toMatchObject({ approved: true, categoryId: rent, categorySource: 'captured' });
    expect((await w.repo.get<Payee>('payees', mall.id))!.defaultCategoryId).toBeNull();
    await w.s.undoCategoryChange(done.undo!);
    expect(await w.all()).toEqual(before);
    expect(await w.s.changeCategory([w.known.id], rent)).toEqual({ count: 0, undo: null, failed: null });
    expect(await w.all()).toEqual(before);
  });

  test('Ready to Assign is for income only; a category that is gone, and Rate change, are refused', async () => {
    const w = await mixed(place);
    const done = await w.s.changeCategory([w.plain.id, w.income.id, (await w.s.addTransaction({ accountId: w.cash.id, date: D, amount: 40 })).id], w.cat('rta'));
    expect(done.count).toBe(1);
    expect((await w.repo.get<Transaction>('transactions', w.plain.id))!.categoryId).toBeNull();
    await expect(w.s.changeCategory([w.plain.id], w.cat('fx_rate_change'))).rejects.toThrow('Rate change');
    await w.repo.softDelete('categories', w.cat('Rent'));
    await expect(w.s.changeCategory([w.plain.id], w.cat('Rent'))).rejects.toThrow('Category not found');
  });

  test('nothing to do, and rows that are gone by now', async () => {
    const w = await mixed(place);
    await w.s.deleteTransaction(w.plain.id);
    const before = await w.all();
    const nothing = { count: 0, undo: null, failed: null };
    for (const ids of [[], [w.plain.id], [w.reconciled.id, w.start.id]]) expect(await w.s.deleteMany(ids)).toEqual(nothing);
    for (const ids of [[], [w.plain.id], [w.split.id, w.out.id, w.lent.id, w.empty.id]]) expect(await w.s.changeCategory(ids, w.cat('Fuel'))).toEqual(nothing);
    expect(await w.all()).toEqual(before);
  });

  test('Undo of a deletion: those that can come back do, whole, and it says how many can\'t and why', async () => {
    const w = await mixed(place);
    const spare = await w.s.createAccount({ name: 'Spare', type: 'cash', currency: 'IQD', startingBalance: 0 });
    const [half] = await w.s.addTransfer({ fromAccountId: w.cash.id, toAccountId: spare.id, amount: 70, date: D });
    const inSpare = await w.s.addTransaction({ accountId: spare.id, date: D, amount: -70 });
    const done = await w.s.deleteMany([w.plain.id, half.id, inSpare.id, w.split.id, w.out.id, w.captured.id]);
    expect(done.count).toBe(6);
    await w.repo.upsert<Account>('accounts', { ...editable((await w.repo.get<Account>('accounts', spare.id))!), closed: true });
    // Another device brought one back with other money.
    await w.repo.upsert<Transaction>('transactions', { ...editable(w.captured), amount: -3_500, amountIqd: -3_500 });
    const r = await w.s.undoDeletions(done.undo!);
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
    expect(await w.s.undoCategoryChange(done.undo!)).toEqual({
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
    await w.s.undoCategoryChange(done.undo!); // again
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

describe('on the web, with 450 payments, some of them transfers and splits', () => {
  const setUp = async () => {
    const w = await world('web');
    const payment = (i: number) => ({ accountId: w.cash.id, date: D, amount: -100 - i, amountIqd: -100 - i, rateMilli: 1000, kind: 'normal', cleared: 'uncleared', approved: true, categorySource: 'manual' }) as Transaction;
    const plain = await w.inner.upsertMany<Transaction>('transactions', Array.from({ length: 399 }, (_, i) => payment(i)));
    for (let i = 0; i < 25; i++) await w.s.addTransfer({ fromAccountId: w.cash.id, toAccountId: w.card.id, amount: 40 + i, date: D });
    const split = await w.s.addTransaction({ accountId: w.cash.id, date: D, amount: -300, splits: [{ categoryId: w.cat('Fuel'), amount: -100 }, { categoryId: w.cat('Rent'), amount: -200 }] });
    // One plain one first, so that a chunk of 200 rows would end between two halves.
    const legs = (await rowsOf(w)).filter((t) => t.kind === 'transfer');
    const ids = [plain[0], ...legs, ...plain.slice(1), split].map((t) => t.id);
    return { ...w, ids, cut: w.cut! };
  };

  test('a deletion takes three writes, and one more for the parts', async () => {
    const w = await setUp();
    w.cut.n = 0;
    expect(await w.s.deleteMany(w.ids)).toMatchObject({ count: 425, failed: null });
    expect(w.cut.n).toBe(4);
    w.cut.n = 0;
    const ids = (await w.s.changeCategory(w.ids, w.cat('Fuel'))).count;
    expect([ids, w.cut.n]).toEqual([0, 0]);
  });

  test('cut in the middle it says how many were deleted, which are left, and Undo brings those back', async () => {
    const w = await setUp();
    const before = await w.all();
    Object.assign(w.cut, { at: 2, n: 0 });
    const done = await w.s.deleteMany(w.ids);
    w.cut.at = Infinity;
    const live = new Set((await rowsOf(w)).map((t) => t.id));
    expect(done.failed!.ids.length).toBeGreaterThan(0);
    expect(new Set(done.failed!.ids)).toEqual(new Set(w.ids.filter((id) => live.has(id))));
    const legs = before.rows.transactions.filter((t) => t.kind === 'transfer');
    for (const t of legs) expect(live.has(t.id)).toBe(live.has(t.transferPeerId!));
    const rest = await w.s.deleteMany(done.failed!.ids);
    expect(done.count + rest.count).toBe(425);
    await w.s.undoDeletions(done.undo!);
    await w.s.undoDeletions(rest.undo!);
    expect(await w.all()).toEqual(before);
  });

  test('cut at the first write nothing is done, and there is nothing to undo', async () => {
    const w = await setUp();
    const before = await w.all();
    for (const run of [() => w.s.deleteMany(w.ids), () => w.s.changeCategory(w.ids, w.cat('Fuel'))]) {
      Object.assign(w.cut, { at: 1, n: 0 });
      const done = await run();
      w.cut.at = Infinity;
      expect(done).toMatchObject({ count: 0, undo: null, failed: { unsure: 0 } });
      expect(await w.all()).toEqual(before);
    }
    w.cut.isDown = true;
    await expect(w.s.deleteMany(w.ids)).rejects.toThrow('no answer'); // before anything was written
  });

  test('the category of 1,200: six writes; cut, the rest are done by trying again; the undo too', async () => {
    const w = await setUp();
    const more = await w.inner.upsertMany<Transaction>('transactions', Array.from({ length: 1_200 }, () => ({ accountId: w.cash.id, date: D, amount: -1, amountIqd: -1 }) as Transaction));
    const ids = more.map((t) => t.id);
    const before = await w.all();
    Object.assign(w.cut, { at: 2, n: 0 });
    const first = await w.s.changeCategory(ids, w.cat('Fuel'));
    w.cut.at = Infinity;
    expect([first.count, first.failed!.ids]).toEqual([200, ids.slice(200)]);
    w.cut.n = 0;
    const second = await w.s.changeCategory(first.failed!.ids, w.cat('Fuel'));
    expect([second.count, second.failed, w.cut.n]).toEqual([1_000, null, 5]);
    await w.s.undoCategoryChange(first.undo!);
    Object.assign(w.cut, { at: 2, n: 0 });
    await expect(w.s.undoCategoryChange(second.undo!)).rejects.toThrow('no answer');
    w.cut.at = Infinity;
    expect(await w.s.undoCategoryChange(second.undo!)).toEqual({ back: 1_000, cant: [] });
    expect(await w.all()).toEqual(before);
  });

  /** 450 with three categories, two sources and two payees. */
  const labelled = async () => {
    const w = await world('web');
    const shops = await w.inner.upsertMany<Payee>('payees', [{ name: 'A', defaultCategoryId: null }, { name: 'B', defaultCategoryId: w.cat('Rent') }] as Payee[]);
    const rows = await w.inner.upsertMany<Transaction>('transactions', Array.from({ length: 450 }, (_, i) => ({
      accountId: w.cash.id, date: D, amount: -100 - i, amountIqd: -100 - i, payeeId: shops[i % 2].id, approved: i % 5 > 0,
      categoryId: [null, w.cat('Fuel'), w.cat('Rent')][i % 3], categorySource: i % 5 > 0 ? 'manual' : 'captured',
    }) as Transaction));
    return { ...w, cut: w.cut!, ids: rows.map((t) => t.id) };
  };
  const mend = (cut: NonNullable<World['cut']>) => Object.assign(cut, { at: Infinity, isWritten: false, goesDown: false, isDown: false, meanwhile: null, before: null, refusal: null, n: 0 });
  const patch = async (w: World, id: string, over: Partial<Transaction>) => w.inner.upsert<Transaction>('transactions', { ...editable((await w.inner.get<Transaction>('transactions', id))!), ...over });
  /** All as before, but for what another device did. */
  const all = async (w: World, id: string, over: Partial<Transaction>) => {
    const { rows } = await w.all();
    return rows.transactions.map((t) => (t.id === id ? { ...t, ...over } : t));
  };

  describe.each([1, 2, 3, 4])('the answer to write %i is lost', (at) => {
    test('a deletion: the server is asked what became of it, so nothing failed, and Undo brings back all', async () => {
      const w = await setUp();
      const before = await w.all();
      Object.assign(w.cut, { at, n: 0, isWritten: true });
      const done = await w.s.deleteMany(w.ids);
      mend(w.cut);
      expect(done).toMatchObject({ count: 425, failed: null });
      expect(await w.s.undoDeletions(done.undo!)).toEqual({ back: 425, cant: [] });
      expect(await w.all()).toEqual(before);
    });

    test('a category: the same', async () => {
      const w = await labelled();
      const before = await w.all();
      Object.assign(w.cut, { at, n: 0, isWritten: true });
      const done = await w.s.changeCategory(w.ids, w.cat('Groceries'));
      mend(w.cut);
      expect(done).toMatchObject({ count: 450, failed: null });
      expect(await w.s.undoCategoryChange(done.undo!)).toEqual({ back: 450, cant: [] });
      expect(await w.all()).toEqual(before);
    });

    test.each([true, false])('and the connection with it (written: %s): it says for how many it is not known; Undo then, or after trying again, brings back all', async (isWritten) => {
      for (const action of ['delete', 'category'] as const)
        for (const isRetried of [true, false]) {
          const w = action === 'delete' ? await setUp() : await labelled();
          const before = await w.all();
          const total = w.ids.length - (action === 'delete' ? 25 : 0);
          const run = async (ids: string[], earlier?: any): Promise<any> => (action === 'delete' ? w.s.deleteMany(ids, earlier) : w.s.changeCategory(ids, w.cat('Groceries'), earlier));
          const undo = async (u: any) => (action === 'delete' ? w.s.undoDeletions(u) : w.s.undoCategoryChange(u));
          Object.assign(w.cut, { at, n: 0, isWritten, goesDown: true });
          let done = await run(w.ids);
          mend(w.cut);
          if (action === 'delete' && at > 3) expect(done.failed).toBeNull(); // the parts and photos of a payment that is gone
          else {
            // The first write of a category teaches the payees.
            const isKnown = action === 'category' && at === 1;
            expect(done.failed.unsure > 0).toBe(!isKnown);
            expect(done.count + done.failed.left).toBe(total);
          }
          if (done.failed && isRetried) done = await run(done.failed.ids, done);
          if (isRetried) expect(done).toMatchObject({ count: total, failed: null });
          if (done.undo) expect(await undo(done.undo)).toEqual({ back: done.count + (done.failed?.unsure ?? 0), cant: [] });
          expect(await w.all()).toEqual(before);
        }
    });
  });

  test('a category that failed after the payees learned it: trying again, then Undo, gives the payees back too', async () => {
    const w = await labelled();
    const before = await w.all();
    Object.assign(w.cut, { at: 2, n: 0 });
    const first = await w.s.changeCategory(w.ids, w.cat('Groceries'));
    mend(w.cut);
    expect(first).toMatchObject({ count: 0, failed: { unsure: 0, left: 450 } });
    const second = await w.s.changeCategory(first.failed!.ids, w.cat('Groceries'), first);
    expect(second).toMatchObject({ count: 450, failed: null });
    await w.s.undoCategoryChange(second.undo!);
    expect(await w.all()).toEqual(before);
  });

  test('tried again with another category: one Undo for both', async () => {
    const w = await labelled();
    const before = await w.all();
    Object.assign(w.cut, { at: 3, n: 0, isWritten: true, goesDown: true });
    const first = await w.s.changeCategory(w.ids, w.cat('Groceries'));
    mend(w.cut);
    expect(first).toMatchObject({ count: 200, failed: { unsure: 200, left: 250 } });
    const second = await w.s.changeCategory(first.failed!.ids, w.cat('bank_fees'), first);
    expect(second).toMatchObject({ count: 450, failed: null });
    expect(await w.s.undoCategoryChange(second.undo!)).toEqual({ back: 450, cant: [] });
    expect(await w.all()).toEqual(before);
  });

  test('tried again after the first part was undone: only the rest is counted, and brought back', async () => {
    const w = await setUp();
    const before = await w.all();
    Object.assign(w.cut, { at: 2, n: 0 });
    const first = await w.s.deleteMany(w.ids);
    mend(w.cut);
    await w.s.undoDeletions(first.undo!);
    const second = await w.s.deleteMany(first.failed!.ids, first);
    expect(second.count).toBe(425 - first.count);
    await w.s.undoDeletions(second.undo!);
    expect(await w.all()).toEqual(before);
  });

  test('refused by the server while another device did the same to one of them: nothing is called done', async () => {
    const refusal = { message: 'permission denied', code: '42501', status: 403 };
    const one = await setUp();
    Object.assign(one.cut, { at: 1, n: 0, refusal, before: () => one.inner.softDelete('transactions', one.ids[0]) });
    expect(await one.s.deleteMany(one.ids)).toMatchObject({ count: 0, undo: null, failed: { left: 425, unsure: 0 } });
    const two = await labelled();
    Object.assign(two.cut, { at: 2, n: 0, refusal, before: (n: number) => (n === 2 ? patch(two, two.ids[0], { categoryId: two.cat('Groceries'), approved: true }) : Promise.resolve()) });
    expect(await two.s.changeCategory(two.ids, two.cat('Groceries'))).toMatchObject({ count: 0, failed: { left: 450, unsure: 0 } });
  });

  test('another device changes a payee, or a payment, while the request is on its way: its change stays, and the category is given all the same', async () => {
    const w = await labelled();
    const payee = (await w.inner.list<Payee>('payees')).find((p) => p.name === 'A')!;
    w.cut.n = 0;
    w.cut.before = async (n) => {
      if (n === 1) await w.inner.upsert<Payee>('payees', { ...editable(payee), name: 'A & sons' });
      if (n === 3) await patch(w, w.ids[0], { amount: -5, amountIqd: -5 });
    };
    const done = await w.s.changeCategory(w.ids, w.cat('Groceries'));
    mend(w.cut);
    expect(done).toMatchObject({ count: 450, failed: null });
    expect((await w.inner.list<Transaction>('transactions', { categoryId: w.cat('Groceries') })).length).toBe(450);
    expect(await w.inner.get<Payee>('payees', payee.id)).toMatchObject({ name: 'A & sons', defaultCategoryId: w.cat('Groceries') });
    w.cut.before = async (n) => n < 9 && w.inner.upsert<Payee>('payees', { ...editable((await w.inner.get<Payee>('payees', payee.id))!), name: `A ${n}` });
    await w.s.undoCategoryChange(done.undo!);
    expect(await w.inner.get<Payee>('payees', payee.id)).toMatchObject({ name: expect.stringMatching(/^A \d$/), defaultCategoryId: null });
    expect(await w.inner.get<Transaction>('transactions', w.ids[0])).toMatchObject({ amount: -5, categoryId: null });
  });

  describe('another device changes a payment between two of the requests', () => {
    const other = { amount: -7_777, amountIqd: -7_777, name: 'there' };

    test('a deletion takes the new amount, and Undo brings that one back', async () => {
      const w = await setUp();
      const last = w.ids[w.ids.length - 2];
      const expected = await all(w, last, other);
      w.cut.n = 0;
      w.cut.meanwhile = async (n) => n === 1 && patch(w, last, other);
      const done = await w.s.deleteMany(w.ids);
      mend(w.cut);
      expect(done.count).toBe(425);
      await w.s.undoDeletions(done.undo!);
      expect((await w.all()).rows.transactions).toEqual(expected);
    });

    test('one that was reconciled there is not deleted', async () => {
      const w = await setUp();
      const last = w.ids[w.ids.length - 2];
      w.cut.n = 0;
      w.cut.meanwhile = async (n) => n === 1 && patch(w, last, { cleared: 'reconciled' });
      expect(await w.s.deleteMany(w.ids)).toMatchObject({ count: 424, failed: null });
      expect(await w.inner.get<Transaction>('transactions', last)).toMatchObject({ cleared: 'reconciled' });
    });

    test('Undo of a deletion leaves one that was entered there again with another amount', async () => {
      const w = await setUp();
      const more = await w.inner.upsertMany<Transaction>('transactions', Array.from({ length: 600 }, () => ({ accountId: w.cash.id, date: D, amount: -1, amountIqd: -1 }) as Transaction));
      const last = more[599].id;
      const expected = await all(w, last, other);
      const done = await w.s.deleteMany(more.map((t) => t.id));
      w.cut.n = 0;
      w.cut.meanwhile = async (n) => n === 1 && w.inner.upsert<Transaction>('transactions', { ...editable(more[599]), ...other });
      expect(await w.s.undoDeletions(done.undo!)).toEqual({ back: 599, cant: [{ why: 'changed meanwhile.', count: 1 }] });
      expect((await w.all()).rows.transactions).toEqual(expected);
    });

    test.each([1, 2, 3])('a category and its Undo never write an amount (write %i)', async (at) => {
      const w = await labelled();
      const [last, another] = w.ids.slice(-2);
      const before = await all(w, last, other);
      w.cut.n = 0;
      w.cut.meanwhile = async (n) => n === at && patch(w, last, other);
      const done = await w.s.changeCategory(w.ids, w.cat('Groceries'));
      expect(done).toMatchObject({ count: 450, failed: null });
      expect(await w.inner.get<Transaction>('transactions', last)).toMatchObject({ ...other, categoryId: w.cat('Groceries') });
      const second = { ...other, amount: -8_888, amountIqd: -8_888 };
      w.cut.n = 0;
      w.cut.meanwhile = async (n) => n === at && patch(w, another, second);
      await w.s.undoCategoryChange(done.undo!);
      expect((await w.all()).rows.transactions).toEqual(before.map((t) => (t.id === another ? { ...t, ...second } : t)));
    });
  });

  test.each([1, 2, 3, 4, 5])('an undo cut at write %i shows no half transfer or split, and works the second time', async (at) => {
    const w = await setUp();
    const before = await w.all();
    const done = await w.s.deleteMany(w.ids);
    Object.assign(w.cut, { at, n: 0 });
    await w.s.undoDeletions(done.undo!).catch(() => null);
    w.cut.at = Infinity;
    const live = await rowsOf(w);
    for (const t of live) {
      if (t.kind === 'transfer') expect(live.some((x) => x.id === t.transferPeerId)).toBe(true);
      if (t.kind === 'split') expect(await w.inner.list('subtransactions', { transactionId: t.id })).toHaveLength(2);
    }
    expect(await w.s.undoDeletions(done.undo!)).toEqual({ back: 425, cant: [] });
    expect(await w.all()).toEqual(before);
  });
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
    await mine.services.undoCategoryChange(change.undo!);
    expect(await same()).toEqual(before);
    const deletion = await mine.services.deleteMany(ids);
    expect((await same()).transactions).toEqual([]);
    await mine.services.undoDeletions(deletion.undo!);
    expect(await same()).toEqual(before);
  }, 60_000);
});
