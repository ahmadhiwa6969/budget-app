// A new entry on the web that is cut off at any write, then changed in any way and saved again: what is stored is the second one only.
import { createEntryTries, createPersonTries, type EntryTries } from '../../src/data/entryTries';
import { createMemoryRepository } from '../../src/data/memoryRepository';
import type { Repository } from '../../src/data/repository';
import { createServices, type Services } from '../../src/data/services';
import type { Account, Assignment, Category, Payee, ScheduledTransaction, Subtransaction, Transaction } from '../../src/domain/types';
import { piecemeal } from '../support/piecemeal';

const TODAY = '2026-12-25';
async function world() {
  const store = createMemoryRepository('b1');
  const seed = createServices(store, () => 1_500_000);
  await seed.seedBudget('Home', ['Groceries', 'Fuel']);
  const account = async (name: string, currency: 'IQD' | 'USD' = 'IQD', type: 'cash' | 'liability' = 'cash') => (await seed.createAccount({ name, type, currency, startingBalance: 0 })).id;
  const at = { cash: await account('Cash'), bank: await account('Bank'), usd: await account('Dollars', 'USD'), ali: await account('Ali', 'IQD', 'liability') };
  await store.upsert<Payee>('payees', { name: 'Shop', defaultCategoryId: null });
  const [food, fuel] = (await store.list<Category>('categories')).filter((c) => !c.systemKey).map((c) => c.id);
  const { repo, cut } = piecemeal(store);
  return { store, cut, repo, s: createServices(repo, () => 1_500_000), tries: createEntryTries(repo), at, food, fuel };
}
type World = Awaited<ReturnType<typeof world>>;

const monthly = (startDate: string) => ({ rule: { freq: 'month' as const, every: 1 }, startDate, remind: false });
/** As the forms save them. */
const KINDS: Record<string, (w: World & { s: Services; tries: EntryTries; repo: Repository }) => Promise<unknown>> = {
  payment: ({ s, tries: { ids, attempt }, at, food }) =>
    attempt(['payment'], () =>
      s.addTransaction({ id: ids.payment, newPayeeId: ids.payee, accountId: at.cash, date: TODAY, amount: -5000, payeeName: 'Bakery', categoryId: food })),
  'another payee and account': ({ s, tries: { ids, attempt }, at, fuel }) =>
    attempt(['payment'], () =>
      s.addTransaction({ id: ids.payment, newPayeeId: ids.payee, accountId: at.bank, date: TODAY, amount: 700, payeeName: 'Bakry', categoryId: fuel })),
  'a known payee': ({ s, tries: { ids, attempt }, at }) =>
    attempt(['payment'], () =>
      s.addTransaction({ id: ids.payment, newPayeeId: ids.payee, accountId: at.cash, date: TODAY, amount: -5000, payeeName: 'Shop' })),
  split: ({ s, tries: { ids, attempt }, at, food, fuel }) =>
    attempt(['payment', 'parts'], () =>
      s.addTransaction({
        id: ids.payment, newPayeeId: ids.payee, accountId: at.cash, date: TODAY, amount: -5000, payeeName: 'Bakery',
        splits: [{ categoryId: food, amount: -2000 }, { categoryId: fuel, amount: -3000 }],
      })),
  'each month, entered twice by now': ({ s, tries: { ids, attempt }, at, food }) =>
    attempt(['schedule'], (isAgain) =>
      s.createSchedule({ id: ids.schedule, isAgain, newPayeeId: ids.payee, accountId: at.cash, payeeName: 'Landlord', categoryId: food, amount: -900, ...monthly('2026-11-20') }, TODAY)),
  'each month, from another day': ({ s, tries: { ids, attempt }, at }) =>
    attempt(['schedule'], (isAgain) => s.createSchedule({ id: ids.schedule, isAgain, accountId: at.cash, amount: -800, ...monthly('2026-12-20') }, TODAY)),
  'each month, later': ({ s, tries: { ids, attempt }, at }) =>
    attempt(['schedule'], (isAgain) => s.createSchedule({ id: ids.schedule, isAgain, accountId: at.cash, amount: -800, ...monthly('2027-01-10') }, TODAY)),
  'each month in dollars': async ({ s, tries: { ids, attempt }, at, food }) =>
    attempt(['payment', 'paymentSchedule'], async (isAgain) => {
      const row = { accountId: at.usd, payeeName: 'Landlord', categoryId: food, amount: -100, newPayeeId: ids.payee };
      const first = await s.addTransaction({ ...row, id: ids.payment, date: '2026-11-20', rateMilli: 1_400_000 });
      await s.createSchedule({ ...row, isAgain, ...monthly('2026-11-20'), firstTransactionId: first.id }, TODAY);
    }),
  transfer: ({ s, tries: { ids, attempt }, at }) =>
    attempt(['payment', 'peer'], () => s.addTransfer({ id: ids.payment, peerId: ids.peer, feeId: ids.fee, fromAccountId: at.cash, toAccountId: at.bank, amount: 5000, date: TODAY })),
  'transfer the other way with a fee': ({ s, tries: { ids, attempt }, at }) =>
    attempt(['payment', 'peer', 'fee'], () =>
      s.addTransfer({ id: ids.payment, peerId: ids.peer, feeId: ids.fee, fromAccountId: at.bank, toAccountId: at.cash, amount: 4000, fee: 50, date: TODAY })),
  'transfer each month': ({ s, tries: { ids, attempt }, at }) =>
    attempt(['schedule'], (isAgain) =>
      s.createSchedule({ id: ids.schedule, isAgain, accountId: at.cash, transferAccountId: at.bank, amount: -600, ...monthly('2026-11-20') }, TODAY)),
  borrowed: ({ s, tries: { ids, attempt }, at }) =>
    attempt(['payment', 'peer'], () => s.addTransfer({ id: ids.payment, peerId: ids.peer, fromAccountId: at.ali, toAccountId: at.cash, amount: 3000, date: TODAY })),
};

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

describe.each(Object.keys(KINDS))('first: %s', (first) => {
  test.each(Object.keys(KINDS))('then: %s', async (second) => {
    const clean = await world();
    await KINDS[second](clean);
    const wanted = await stored(clean);
    for (let at = 1, isCut = true; isCut; at++)
      for (const isWritten of [false, true]) {
        const w = await world();
        Object.assign(w.cut, { at, isWritten, n: 0 });
        isCut = await KINDS[first](w).then(() => false, (e: Error) => e.message === 'no answer');
        w.cut.at = Infinity;
        if (!isCut) break;
        await KINDS[second](w);
        expect({ at, isWritten, ...(await stored(w)) }).toEqual({ at, isWritten, ...wanted });
      }
  });
});

test.each([
  ['transfer the other way with a fee', 'each month, entered twice by now', 'split', 1],
  ['each month in dollars', 'transfer', 'payment', 5],
  ['split', 'transfer each month', 'each month in dollars', 3],
] as const)('first: %s; then: %s, cut off as well; at last: %s', async (first, second, third, firstAt) => {
  const clean = await world();
  await KINDS[third](clean);
  const wanted = await stored(clean);
  let cuts = 0;
  for (let at = 1, isCut = true; isCut; at++)
    for (const isWritten of [false, true]) {
      const w = await world();
      const isCutOff = async (kind: string, n: number, isThere: boolean) => {
        Object.assign(w.cut, { at: n, isWritten: isThere, n: 0 });
        const result = await KINDS[kind](w).then(() => false, (e: Error) => e.message === 'no answer');
        w.cut.at = Infinity;
        return result;
      };
      expect(await isCutOff(first, firstAt, true)).toBe(true);
      isCut = await isCutOff(second, at, isWritten);
      if (!isCut) break;
      cuts++;
      await KINDS[third](w);
      expect({ at, isWritten, ...(await stored(w)) }).toEqual({ at, isWritten, ...wanted });
    }
  expect(cuts).toBeGreaterThan(3);
});

test('after a save that did everything, the next one is another entry', async () => {
  const w = await world();
  await KINDS.transfer(w);
  await KINDS.payment(w);
  expect((await stored(w)).payments).toHaveLength(3);
});

test('a payee that another payment uses by now stays, under its own name', async () => {
  const w = await world();
  Object.assign(w.cut, { at: 2, isWritten: true, n: 0 });
  await expect(KINDS.payment(w)).rejects.toThrow('no answer');
  w.cut.at = Infinity;
  await w.s.addTransaction({ accountId: w.at.bank, date: TODAY, amount: -1, payeeName: 'Bakery' });
  await KINDS['another payee and account'](w);
  const { payees, payments } = await stored(w);
  expect(payees).toEqual(['Bakery', 'Bakry', 'Shop']);
  expect(payments.map((p) => [JSON.parse(p).payee, JSON.parse(p).amount]).sort()).toEqual([['Bakery', -1], ['Bakry', 700]]);
});

test('on the phone a failed save has written nothing: nothing is taken back, and the next one is a first one', async () => {
  const store = createMemoryRepository('b1');
  const { attempt } = createEntryTries(store);
  const removed = jest.spyOn(store, 'transaction');
  const again: boolean[] = [];
  await expect(attempt(['payment'], async (isAgain) => { again.push(isAgain); throw new Error('disk full'); })).rejects.toThrow('disk full');
  await attempt(['payment'], async (isAgain) => void again.push(isAgain));
  expect(again).toEqual([false, false]);
  expect(removed).not.toHaveBeenCalled();
});

test('a second save while one runs is refused, and writes nothing; the first is not disturbed; the next one can begin', async () => {
  const w = await world();
  let release!: () => void;
  w.cut.held = new Promise((ok) => (release = ok));
  const first = KINDS.transfer(w);
  await expect(KINDS.payment(w)).rejects.toThrow('still being saved');
  release();
  await first;
  const { payments } = await stored(w);
  expect(payments.map((p) => [JSON.parse(p).kind, JSON.parse(p).peer])).toEqual([['transfer', 'there'], ['transfer', 'there']]);
  await KINDS.payment(w);
  expect((await stored(w)).payments).toHaveLength(3);
});

describe('someone whose name was put right stays when anything refers to them', () => {
  type Use = (w: World, id: string) => Promise<unknown>;
  const tx = (w: World, more: object) =>
    w.s.addTransaction({ accountId: w.at.bank, date: TODAY, amount: -3, ...more });
  const favourite = (w: World, more: object) =>
    w.s.saveFavourite({ name: 'F', mode: 'expense', amount: 1, accountId: w.at.bank, payeeId: null, categoryId: null, memo: null, ...more });
  const schedule = { rule: { freq: 'month' as const, every: 1 }, startDate: '2027-02-01', remind: false };

  const CATEGORY: Record<string, Use> = {
    payment: (w, id) => tx(w, { categoryId: id }),
    'part of a split': (w, id) => tx(w, { splits: [{ categoryId: id, amount: -1 }, { categoryId: w.food, amount: -2 }] }),
    schedule: (w, id) => w.s.createSchedule({ ...schedule, accountId: w.at.bank, amount: -1, categoryId: id }, TODAY),
    assignment: (w, id) => w.store.upsert<Assignment>('assignments', { categoryId: id, month: '2026-12', amountIqd: 5 }),
    'default of a payee': (w, id) => w.store.upsert<Payee>('payees', { name: 'P', defaultCategoryId: id }),
    favourite: (w, id) => favourite(w, { categoryId: id }),
  };
  const ACCOUNT: Record<string, Use> = {
    transfer: (w, id) => w.s.addTransfer({ fromAccountId: id, toAccountId: w.at.bank, amount: 1, date: TODAY }),
    'schedule from it': (w, id) => w.s.createSchedule({ ...schedule, accountId: id, transferAccountId: w.at.bank, amount: -1 }, TODAY),
    'schedule to it': (w, id) => w.s.createSchedule({ ...schedule, accountId: w.at.bank, transferAccountId: id, amount: -1 }, TODAY),
    shortcut: (w, id) => w.s.saveShortcut({ name: 'S', fromAccountId: w.at.bank, toAccountId: id, amount: null, fee: null }),
    favourite: (w, id) => favourite(w, { accountId: id }),
  };
  const add = (w: World, table: 'categories' | 'accounts', id: string, name: string) =>
    table === 'accounts'
      ? w.s.createAccount({ id, name, type: 'liability', currency: 'IQD', startingBalance: 0 })
      : w.store.get<Category>('categories', w.food).then((c) => w.s.createCategory({ id, groupId: c!.groupId, name }));
  async function putRight(table: 'categories' | 'accounts', use?: Use) {
    const w = await world();
    const attempt = createPersonTries(w.repo);
    let old = '';
    await expect(attempt(async (id) => { await add(w, table, (old = id), 'Aly'); throw new Error('no answer'); })).rejects.toThrow('no answer');
    await use?.(w, old);
    const warn = jest.spyOn(console, 'warn').mockImplementation(() => {});
    await attempt(async (id) => (await add(w, table, id, 'Ali two')).id);
    warn.mockRestore();
    return (await w.store.get(table, old)) !== null;
  }
  test('unused: they go', async () => {
    expect([await putRight('categories'), await putRight('accounts')]).toEqual([false, false]);
  });
  test.each(Object.keys(CATEGORY))('Lent to: %s', async (k) => expect(await putRight('categories', CATEGORY[k])).toBe(true));
  test.each(Object.keys(ACCOUNT))('I owe: %s', async (k) => expect(await putRight('accounts', ACCOUNT[k])).toBe(true));
  test.each(['subtransactions', 'budget_settings'])('when %s cannot be read', async (table) => {
    const isKept = await putRight('categories', async (w) => {
      const { list } = w.repo;
      w.repo.list = ((t: never, where: never) => (t === table ? Promise.reject(new Error('no answer')) : list(t, where))) as Repository['list'];
    });
    expect(isKept).toBe(true);
  });

  test.each<[string, Use]>([
    ['favourite', (w, id) => favourite(w, { payeeId: id })],
    ['schedule', (w) => w.s.createSchedule({ ...schedule, accountId: w.at.bank, amount: -1, payeeName: 'Bakery' }, TODAY)],
  ])('a payee: %s', async (_name, use) => {
    const w = await world();
    Object.assign(w.cut, { at: 2, isWritten: true, n: 0 });
    await expect(KINDS.payment(w)).rejects.toThrow('no answer');
    w.cut.at = Infinity;
    const { id } = (await w.store.list<Payee>('payees')).find((p) => p.name === 'Bakery')!;
    await use(w, id);
    await KINDS['another payee and account'](w);
    expect(await w.store.get('payees', id)).not.toBeNull();
  });
});
