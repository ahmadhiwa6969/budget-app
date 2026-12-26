/**
 * @jest-environment node
 */
// The web's own repository on Postgres with the real migrations: rows that another device wrote at the same moment, refusals and lost answers.
import { UndoRefused } from '../../src/data/deletion';
import { createServices } from '../../src/data/services';
import { createSupabaseRepository } from '../../src/data/supabaseRepository';
import type { Assignment, Category, Transaction } from '../../src/domain/types';
import { BUDGET } from '../support/fullBudget';
import { type PgServer, pgServer } from '../support/pgServer';

const M = '2026-12';
let server: PgServer;
beforeAll(async () => void (server = await pgServer()), 60_000);
beforeEach(() => server.restart(), 20_000);
afterAll(() => server.close());

async function web() {
  await server.client.rpc('create_budget', { p_id: BUDGET, p_name: 'Home' });
  // A client of its own: its clock must not know the times of the test before, or the other device would be the older one.
  const repo = createSupabaseRepository({ ...server.client } as typeof server.client, BUDGET);
  const s = createServices(repo, () => 1000);
  await s.seedBudget('Home', ['Groceries', 'Fuel', 'Rent']);
  const cats = await repo.list<Category>('categories');
  const [groceries, fuel, rent] = ['Groceries', 'Fuel', 'Rent'].map((n) => cats.find((c) => c.name === n)!.id);
  const cash = await s.createAccount({ name: 'Cash', type: 'cash', currency: 'IQD', startingBalance: 0 });
  const card = await s.createAccount({ name: 'Card', type: 'card', currency: 'IQD', startingBalance: 0 });
  await s.assign(groceries, M, 100);
  await s.assign(rent, M, 30);
  const amounts = async () => {
    const rows = await repo.list<Assignment>('assignments', { month: M });
    return [groceries, rent, fuel].map((id) => rows.find((a) => a.categoryId === id)?.amountIqd ?? 0);
  };
  /** Another device, whose clock is an hour ahead, does this just before request number `n` from now arrives. */
  const other = (n: number, sql: string, params: unknown[] = []) => {
    let k = 0;
    server.net.onPush = async () => {
      if (++k === n) await server.pg.query(sql, params);
    };
  };
  const theirs = (id: string, amount: number, n = 1) =>
    other(n, `update assignments set amount_iqd = $1, updated_at = now() + interval '1 hour' where category_id = $2 and not deleted`, [amount, id]);
  const lose = (n: number) => {
    let k = 0;
    server.net.loseAnswer = () => ++k === n;
  };
  return { repo, s, groceries, fuel, rent, cash, card, amounts, other, theirs, lose };
}

test('a move and its undo, a deletion and its undo', async () => {
  const w = await web();
  const done = await w.s.moveMoney(w.groceries, w.rent, M, 40);
  expect(await w.amounts()).toEqual([60, 70, 0]);
  await w.s.undoAssigned(done!.undo);
  expect(await w.amounts()).toEqual([100, 30, 0]);
  const t = await w.s.addTransaction({ accountId: w.cash.id, date: '2026-12-20', amount: -7, categoryId: w.groceries });
  const gone = await w.s.deleteCategory(w.groceries, w.rent);
  expect(await w.amounts()).toEqual([0, 130, 0]);
  expect(await w.s.undoCategoryDeletion(gone.undo)).toEqual({ changed: 0 });
  expect(await w.amounts()).toEqual([100, 30, 0]);
  expect((await w.repo.get<Transaction>('transactions', t.id))!.categoryId).toBe(w.groceries);
}, 30_000);

test.each(['groceries', 'rent'] as const)('the server keeps the newer amount of %s: the move is made on both sides all the same, and undone on both', async (who) => {
  const w = await web();
  w.theirs(w[who], 1_000);
  const done = await w.s.moveMoney(w.groceries, w.rent, M, 40);
  const was = who === 'rent' ? [100, 1_000] : [1_000, 30];
  expect(await w.amounts()).toEqual([was[0] - 40, was[1] + 40, 0]);
  await w.s.undoAssigned(done!.undo);
  expect(await w.amounts()).toEqual([...was, 0]);
}, 30_000);

test.each(['groceries', 'rent'] as const)('the same during the undo of a move, at %s: refused on both sides', async (who) => {
  const w = await web();
  const done = await w.s.moveMoney(w.groceries, w.rent, M, 40);
  w.theirs(w[who], 1_000);
  await expect(w.s.undoAssigned(done!.undo)).rejects.toBeInstanceOf(UndoRefused);
  expect(await w.amounts()).toEqual(who === 'rent' ? [60, 1_000, 0] : [1_000, 70, 0]);
}, 30_000);

test('another device makes the row first (23505): the amounts add up', async () => {
  const w = await web();
  w.other(1, `insert into assignments (id, budget_id, updated_at, category_id, month, amount_iqd) values (gen_random_uuid(), $1, now(), $2, $3, 5)`, [BUDGET, w.fuel, M]);
  await w.s.moveMoney(w.groceries, w.fuel, M, 40);
  expect(server.net.refused.join()).toContain('assignments_category_month_uq');
  expect(await w.amounts()).toEqual([60, 30, 45]);
}, 30_000);

test('a lost answer is found out by the times, not by one amount that is right by chance', async () => {
  const w = await web();
  w.lose(1);
  const done = await w.s.moveMoney(w.groceries, w.rent, M, 40);
  expect(await w.amounts()).toEqual([60, 70, 0]);
  await w.s.undoAssigned(done!.undo);
  expect(await w.amounts()).toEqual([100, 30, 0]);
  server.net.loseAnswer = () => false;
  server.net.pushesLeft = 0;
  await expect(w.s.moveMoney(w.groceries, w.rent, M, 40)).rejects.toThrow('Network request failed');
}, 30_000);

test('refused by the server: thrown with its code, though another device has done the same to one of the rows', async () => {
  const w = await web();
  server.net.refuse = () => 'canceling statement due to statement timeout';
  w.theirs(w.rent, 70);
  await expect(w.s.moveMoney(w.groceries, w.rent, M, 40)).rejects.toMatchObject({ code: '57014', status: 500 });
  expect(await w.amounts()).toEqual([100, 70, 0]);
}, 30_000);

test.each([0, 1])('leg %i of a transfer is changed there while it is deleted, or brought back: never one leg alone', async (n) => {
  const w = await web();
  const legs = await w.s.addTransfer({ fromAccountId: w.cash.id, toAccountId: w.card.id, amount: 40, date: '2026-12-20' });
  const live = async () => (await w.repo.listIn<Transaction>('transactions', 'id', legs.map((t) => t.id))).length;
  w.other(1, `update transactions set name = 'there', updated_at = now() + interval '1 hour' where id = $1`, [legs[n].id]);
  const deletion = await w.s.deleteTransaction(legs[0].id);
  expect(await live()).toBe(0);
  w.other(1, `update transactions set updated_at = now() + interval '2 hours' where id = $1`, [legs[n].id]);
  await w.s.undoDeletion(deletion);
  expect(await live()).toBe(2);
}, 30_000);

test('many payments get a category while another device changes one of them: all have it, with the new amount', async () => {
  const w = await web();
  const rows = [];
  for (const amount of [-1, -2, -3]) rows.push(await w.s.addTransaction({ accountId: w.cash.id, date: '2026-12-20', amount, categoryId: w.rent, payeeName: 'Shop' }));
  w.other(2, `update transactions set amount = -9, amount_iqd = -9, updated_at = now() + interval '1 hour' where id = $1`, [rows[1].id]);
  const done = await w.s.changeCategory(rows.map((t) => t.id), w.fuel);
  expect(done).toMatchObject({ count: 3, failed: null });
  expect((await w.repo.list<Transaction>('transactions', { categoryId: w.fuel })).map((t) => t.amount).sort()).toEqual([-1, -3, -9]);
}, 30_000);

test('the time of each stored row, deleted ones too', async () => {
  const w = await web();
  const t = await w.s.addTransaction({ accountId: w.cash.id, date: '2026-12-20', amount: -1, categoryId: w.rent });
  await w.repo.softDelete('transactions', t.id);
  const { updatedAt } = (await w.repo.getIncludingDeleted<Transaction>('transactions', t.id))!;
  expect([...(await w.repo.stampsOf!('transactions', [t.id, BUDGET]))]).toEqual([[t.id, updatedAt]]);
}, 30_000);
