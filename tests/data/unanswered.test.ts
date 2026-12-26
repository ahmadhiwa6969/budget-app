// A new entry on the web whose answer is lost, then changed in any way and saved again: what is stored is the second one only.
import { createMemoryRepository } from '../../src/data/memoryRepository';
import { createServices } from '../../src/data/services';
import { createTries } from '../../src/data/unanswered';
import type { Account, Assignment, Category, Payee, ScheduledTransaction, Subtransaction, Transaction } from '../../src/domain/types';
import { webStore } from '../support/webStore';

const TODAY = '2026-12-25';
async function world() {
  const { repo, store, line } = webStore();
  const seed = createServices(store, () => 1_500_000);
  await seed.seedBudget('Home', ['Groceries', 'Fuel']);
  const account = async (name: string, currency: 'IQD' | 'USD' = 'IQD', type: 'cash' | 'liability' = 'cash') => (await seed.createAccount({ name, type, currency, startingBalance: 0 })).id;
  const at = { cash: await account('Cash'), bank: await account('Bank'), usd: await account('Dollars', 'USD'), ali: await account('Ali', 'IQD', 'liability') };
  await store.upsert<Payee>('payees', { name: 'Shop', defaultCategoryId: null });
  const [food, fuel] = (await store.list<Category>('categories')).filter((c) => !c.systemKey).map((c) => c.id);
  return { store, line, repo, seed, s: createServices(repo, () => 1_500_000), attempt: createTries(repo), at, food, fuel };
}
type World = Awaited<ReturnType<typeof world>>;

const monthly = (startDate: string) => ({ rule: { freq: 'month' as const, every: 1 }, startDate, remind: false });
/** As the forms save them. */
const KINDS: Record<string, (w: World) => Promise<unknown>> = {
  payment: ({ s, at, food }) => s.addTransaction({ accountId: at.cash, date: TODAY, amount: -5000, payeeName: 'Bakery', categoryId: food }),
  'another payee and account': ({ s, at, fuel }) => s.addTransaction({ accountId: at.bank, date: TODAY, amount: 700, payeeName: 'Bakry', categoryId: fuel }),
  'a known payee': ({ s, at }) => s.addTransaction({ accountId: at.cash, date: TODAY, amount: -5000, payeeName: 'Shop' }),
  split: ({ s, at, food, fuel }) =>
    s.addTransaction({ accountId: at.cash, date: TODAY, amount: -5000, payeeName: 'Bakery', splits: [{ categoryId: food, amount: -2000 }, { categoryId: fuel, amount: -3000 }] }),
  'each month, entered twice by now': ({ s, at, food }) =>
    s.createSchedule({ accountId: at.cash, payeeName: 'Landlord', categoryId: food, amount: -900, ...monthly('2026-11-20') }, TODAY),
  'each month, later': ({ s, at }) => s.createSchedule({ accountId: at.cash, amount: -800, ...monthly('2027-01-10') }, TODAY),
  transfer: ({ s, at }) => s.addTransfer({ fromAccountId: at.cash, toAccountId: at.bank, amount: 5000, date: TODAY }),
  'transfer the other way with a fee': ({ s, at }) => s.addTransfer({ fromAccountId: at.bank, toAccountId: at.cash, amount: 4000, fee: 50, date: TODAY }),
  'transfer each month': ({ s, at }) => s.createSchedule({ accountId: at.cash, transferAccountId: at.bank, amount: -600, ...monthly('2026-11-20') }, TODAY),
  borrowed: ({ s, at }) => s.addTransfer({ fromAccountId: at.ali, toAccountId: at.cash, amount: 3000, date: TODAY }),
};
const save = (w: World, kind: string) => w.attempt(() => KINDS[kind](w));
const MAYBE = "The server didn't answer, so this may be saved already. You can safely try again: it isn't saved twice.";
/** Nobody answers a save. */
async function lost(w: World, kind: string, how: 'unsent' | 'unheard') {
  w.line.lose = how;
  await expect(save(w, kind)).rejects.toThrow(MAYBE);
  w.line.mend();
}

/** What is there, in words that don't depend on ids. */
async function stored({ store }: World) {
  const names = new Map((await store.list<Account | Category | Payee>('accounts')).map((a) => [a.id, a.name]));
  for (const t of ['categories', 'payees'] as const) for (const r of await store.list<Category>(t)) names.set(r.id, r.name);
  const name = (id: string | null) => (id === null ? null : (names.get(id) ?? 'GONE'));
  const all = await store.list<Transaction>('transactions');
  const schedules = await store.list<ScheduledTransaction>('scheduled_transactions');
  const has = (rows: { id: string }[], id: string | null) => id && (rows.some((r) => r.id === id) ? 'there' : 'GONE');
  const parts = await store.list<Subtransaction>('subtransactions');
  return {
    payments: all.map((t) => ({
      ...{ kind: t.kind, account: name(t.accountId), date: t.date, amount: t.amount, iqd: t.amountIqd, payee: name(t.payeeId), category: name(t.categoryId), approved: t.approved },
      peer: has(all, t.transferPeerId), to: name(t.transferAccountId), schedule: has(schedules, t.scheduleId),
      parts: parts.filter((p) => p.transactionId === t.id).map((p) => [name(p.categoryId), p.amount, p.amountIqd]),
    })).map((t) => JSON.stringify(t)).sort(),
    lostParts: parts.filter((p) => !all.some((t) => t.id === p.transactionId && t.kind === 'split')).length,
    schedules: schedules.map(({ accountId, amount, startDate, enteredCount, nextDate, payeeId }) => [name(accountId), amount, startDate, enteredCount, nextDate, name(payeeId)]),
    payees: (await store.list<Payee>('payees')).map((p) => p.name).sort(),
  };
}

const HOW = ['unsent', 'unheard'] as const;
describe.each(Object.keys(KINDS))('first: %s', (first) => {
  test.each(Object.keys(KINDS))('then: %s', async (second) => {
    const clean = await world();
    await save(clean, second);
    const wanted = await stored(clean);
    for (const how of HOW) {
      const w = await world();
      await lost(w, first, how);
      await save(w, second);
      expect({ how, ...(await stored(w)) }).toEqual({ how, ...wanted });
    }
  });
});

test.each(HOW.flatMap((a) => HOW.map((b) => [a, b] as const)))('two saves without an answer (%s, %s), and a wait with the line down: only the third is there', async (a, b) => {
  const clean = await world();
  await save(clean, 'split');
  const w = await world();
  await lost(w, 'transfer the other way with a fee', a);
  w.line.isDown = true;
  await expect(save(w, 'payment')).rejects.toThrow(MAYBE);
  w.line.mend();
  // The answer to what takes the first back is lost.
  if (a === 'unheard') {
    w.line.before = async () => void (w.line.commits === 2 && (w.line.lose = 'unheard'));
    await expect(save(w, 'payment')).rejects.toThrow(MAYBE);
    w.line.mend();
  }
  await lost(w, 'each month, entered twice by now', b);
  await save(w, 'split');
  expect(await stored(w)).toEqual(await stored(clean));
});

test('after a save that did everything, the next one is another entry', async () => {
  const w = await world();
  await save(w, 'transfer');
  await save(w, 'payment');
  expect((await stored(w)).payments).toHaveLength(3);
});

test('a refusal is known: nothing is taken back', async () => {
  const w = await world();
  w.line.refusal = { message: 'canceling statement due to statement timeout', code: '57014', status: 500 };
  await expect(save(w, 'transfer')).rejects.toThrow("The server couldn't do this. Please try again.");
  w.line.mend();
  await save(w, 'transfer');
  expect(w.line.commits).toBe(1);
  expect((await stored(w)).payments).toHaveLength(2);
});

test('another device changed the payment meanwhile: it stays as that made it, and nothing is saved beside it', async () => {
  const w = await world();
  await lost(w, 'payment', 'unheard');
  const [t] = await w.store.list<Transaction>('transactions', { amount: -5000 });
  await w.seed.updateTransaction(t.id, { amount: -6000 });
  await expect(save(w, 'transfer')).rejects.toThrow('This was saved already, and changed on another device since. Please close this and look at it.');
  expect((await stored(w)).payments.map((p) => JSON.parse(p).amount)).toEqual([-6000]);
});

test('on the phone a failed save has written nothing: nothing is taken back', async () => {
  const store = createMemoryRepository('b1');
  const attempt = createTries(store);
  const transaction = jest.spyOn(store, 'transaction');
  await expect(attempt(() => Promise.reject(new Error('disk full')))).rejects.toThrow('disk full');
  expect(await attempt(async () => 1)).toBe(1);
  expect(transaction).not.toHaveBeenCalled();
});

test('a second save while one runs is refused, and writes nothing; the next one can begin', async () => {
  const w = await world();
  let release!: () => void;
  w.line.held = new Promise<void>((ok) => (release = ok));
  const first = save(w, 'transfer');
  await expect(save(w, 'payment')).rejects.toThrow('still being saved');
  release();
  await first;
  expect((await stored(w)).payments.map((p) => [JSON.parse(p).kind, JSON.parse(p).peer])).toEqual([['transfer', 'there'], ['transfer', 'there']]);
  w.line.mend();
  await save(w, 'payment');
  expect((await stored(w)).payments).toHaveLength(3);
});

test.each(HOW.flatMap((how) => (['enterNow', 'skipNext'] as const).map((what) => [what, how] as const)))('%s of a bill, tapped again after a lost answer (%s): once', async (what, how) => {
  const w = await world();
  const bill = await w.seed.createSchedule({ accountId: w.at.cash, amount: -800, ...monthly('2027-01-10') }, TODAY);
  const tap = () => (what === 'enterNow' ? w.s.enterNow(bill.id, TODAY, 0) : w.s.skipNext(bill.id, 0));
  w.line.lose = how;
  await expect(tap()).rejects.toThrow("The server didn't answer");
  w.line.mend();
  if (how === 'unsent') await tap();
  else await expect(tap()).rejects.toThrow('This was entered or skipped already. Please look again.');
  const { payments, schedules } = await stored(w);
  expect([payments.length, schedules]).toEqual([what === 'enterNow' ? 1 : 0, [['Cash', -800, '2027-01-10', 1, '2027-02-10', null]]]);
});

describe('someone whose name was put right stays when anything refers to them', () => {
  type Use = (w: World, id: string) => Promise<unknown>;
  const tx = (w: World, more: object) => w.seed.addTransaction({ accountId: w.at.bank, date: TODAY, amount: -3, ...more });
  const favourite = (w: World, more: object) =>
    w.seed.saveFavourite({ name: 'F', mode: 'expense', amount: 1, accountId: w.at.bank, payeeId: null, categoryId: null, memo: null, ...more });
  const schedule = (w: World, more: object) => w.seed.createSchedule({ accountId: w.at.bank, amount: -1, ...monthly('2027-02-01'), ...more }, TODAY);
  const CATEGORY: Record<string, Use> = {
    payment: (w, id) => tx(w, { categoryId: id }),
    'part of a split': (w, id) => tx(w, { splits: [{ categoryId: id, amount: -1 }, { categoryId: w.food, amount: -2 }] }),
    schedule: (w, id) => schedule(w, { categoryId: id }),
    assignment: (w, id) => w.store.upsert<Assignment>('assignments', { categoryId: id, month: '2026-12', amountIqd: 5 }),
    'default of a payee': (w, id) => w.store.upsert<Payee>('payees', { name: 'P', defaultCategoryId: id }),
    favourite: (w, id) => favourite(w, { categoryId: id }),
  };
  const ACCOUNT: Record<string, Use> = {
    transfer: (w, id) => w.seed.addTransfer({ fromAccountId: id, toAccountId: w.at.bank, amount: 1, date: TODAY }),
    'schedule from it': (w, id) => schedule(w, { accountId: id, transferAccountId: w.at.bank }),
    'schedule to it': (w, id) => schedule(w, { transferAccountId: id }),
    shortcut: (w, id) => w.seed.saveShortcut({ name: 'S', fromAccountId: w.at.bank, toAccountId: id, amount: null, fee: null }),
    favourite: (w, id) => favourite(w, { accountId: id }),
  };
  const PAYEE: Record<string, Use> = {
    payment: (w) => tx(w, { payeeName: 'Aly' }),
    schedule: (w) => schedule(w, { payeeName: 'Aly' }),
    favourite: (w, id) => favourite(w, { payeeId: id }),
  };
  const add = (w: World, table: 'categories' | 'accounts' | 'payees', name: string) => async () => {
    if (table === 'accounts') return w.s.createAccount({ name, type: 'liability', currency: 'IQD', startingBalance: 0 });
    if (table === 'payees') return w.s.addTransaction({ accountId: w.at.cash, date: TODAY, amount: -1, payeeName: name });
    return w.s.createCategory({ groupId: (await w.store.get<Category>('categories', w.food))!.groupId, name });
  };
  async function isKept(table: 'categories' | 'accounts' | 'payees', use?: Use) {
    const w = await world();
    w.line.lose = 'unheard';
    await expect(w.attempt<unknown>(add(w, table, 'Aly'))).rejects.toThrow(MAYBE);
    w.line.mend();
    const named = async (name: string) => (await w.store.list<Payee>(table, { name }))[0];
    await use?.(w, (await named('Aly')).id);
    await w.attempt<unknown>(add(w, table, 'Ali two'));
    expect(await named('Ali two')).toBeDefined();
    return (await named('Aly')) !== undefined;
  }
  test.each(['categories', 'accounts', 'payees'] as const)('unused %s go', async (table) => expect(await isKept(table)).toBe(false));
  test.each(Object.keys(CATEGORY))('Lent to: %s', async (k) => expect(await isKept('categories', CATEGORY[k])).toBe(true));
  test.each(Object.keys(ACCOUNT))('I owe: %s', async (k) => expect(await isKept('accounts', ACCOUNT[k])).toBe(true));
  test.each(Object.keys(PAYEE))('a payee: %s', async (k) => expect(await isKept('payees', PAYEE[k])).toBe(true));
});
