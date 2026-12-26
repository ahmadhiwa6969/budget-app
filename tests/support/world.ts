import { createMemoryRepository } from '../../src/data/memoryRepository';
import { createReceiptServices } from '../../src/data/receiptServices';
import { ALL_TABLES, type TableName } from '../../src/data/repository';
import { createServices } from '../../src/data/services';
import { createSupabaseRepository } from '../../src/data/supabaseRepository';
import { computeBudget } from '../../src/domain/budget';
import type { Account, Assignment, Category, CategoryGroup, Subtransaction, Transaction } from '../../src/domain/types';
import { buildSnapshot } from '../../src/features/widgets/snapshot';
import { BUDGET, emptyBudget } from './fullBudget';
import { contentOf, type PgServer, pgServer } from './pgServer';

// A budget with four accounts in each place that the app keeps one: SQLite, memory, and the server, as the web has it.

export const D = '2026-12-20';
const RATES: Record<string, number> = { USD: 1_500_000, EUR: 1_600_000 };
export const photoId = (n: number) => `01900000-0000-7000-8000-0000000d000${n}`;
export const photo = (n: number, transactionId: string) => ({ id: photoId(n), transactionId, size: 300_000, width: 1200, height: 1600 });

// Postgres takes its time when many tests run side by side.
jest.setTimeout(60_000);

let server: PgServer | null = null;
afterAll(async () => {
  await server?.close();
  server = null;
});
/** The server that has the web's budgets. */
export const theServer = () => server!;

const makers = {
  phone: async () => {
    const b = await emptyBudget();
    return { repo: b.repo, net: null, inner: b.repo, db: b.db };
  },
  memory: async () => {
    const repo = createMemoryRepository(BUDGET);
    return { repo, net: null, inner: repo, db: null };
  },
  web: async () => {
    server ??= await pgServer();
    await server.restart();
    const { client, net } = server.connect();
    await client.rpc('create_budget', { p_id: BUDGET, p_name: 'Home' });
    return { repo: createSupabaseRepository(client, BUDGET), net, inner: createSupabaseRepository(server.connect().client, BUDGET), db: null };
  },
};
export type Place = keyof typeof makers;
export const PLACES = Object.keys(makers) as Place[];

/** `net`: what happens to the requests of `repo` on the web. `inner`: the same budget as another device has it. */
export async function world(place: Place) {
  const { repo, net, inner, db } = await makers[place]();
  const s = createServices(repo, (c) => RATES[c] ?? 1000);
  const r = createReceiptServices(repo);
  if (!(await repo.list('categories')).length) await s.seedBudget('Home', ['Groceries', 'Fuel', 'Rent']);
  const cats = await repo.list<Category>('categories');
  const cat = (name: string) => (cats.find((c) => c.name === name) ?? cats.find((c) => c.systemKey === name))!.id;
  const account = (name: string, type: Account['type'], currency: Account['currency'] = 'IQD') => s.createAccount({ name, type, currency, startingBalance: 100_000 });
  const cash = await account('Cash', 'cash');
  const card = await account('Card', 'card');
  const usd = await account('Dollars', 'wallet', 'USD');
  const ali = await account('Ali', 'liability');
  /** Everything the owner can see: every live row, the budget, the balances and the widgets. */
  const all = async () => {
    const list = <T>(t: TableName) => inner.list<T>(t);
    const rows = await contentOf((t) => list(t));
    const accounts = await list<Account>('accounts');
    const categories = await list<Category>('categories');
    const transactions = await list<Transaction>('transactions');
    const budget = computeBudget(
      { accounts, categories, transactions, subtransactions: await list<Subtransaction>('subtransactions'), assignments: await list<Assignment>('assignments') },
      '2026-12',
    );
    const balances = Object.fromEntries(accounts.map((a) => [a.id, transactions.filter((t) => t.accountId === a.id).reduce((n, t) => n + t.amount, 0)]));
    // What was written last decides what the widgets offer first, and an undo is a write.
    const { defaultAccountId: _d, lastCategoryByLiability: _l, ...widgets } = buildSnapshot({
      budgetId: BUDGET, seeded: true, showAmounts: true, accounts, categories, groups: await list<CategoryGroup>('category_groups'), transactions,
      rtaIqd: budget.readyToAssign, balances, now: '2026-12-21T10:00:00.000Z',
    });
    return { rows, budget, balances, widgets };
  };
  /** Deletes and brings back; returns the rows that were gone. */
  const thereAndBack = async (id: string, opts?: { force?: boolean }) => {
    const before = await all();
    const deletion = await s.deleteTransaction(id, opts);
    const without = await all();
    expect(without).not.toEqual(before);
    await s.undoDeletion(deletion);
    expect(await all()).toEqual(before);
    const ids = (w: typeof before, t: string) => w.rows[t].map((x) => x.id);
    return Object.fromEntries(ALL_TABLES.map((t) => [t, ids(before, t).filter((x) => !ids(without, t).includes(x)).length]).filter(([, n]) => n));
  };
  net?.reset();
  return { repo, inner, net, db, s, r, cat, cash, card, usd, ali, all, thereAndBack };
}
