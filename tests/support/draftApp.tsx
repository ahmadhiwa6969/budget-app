// The real app shell over a database and a phone that outlast it: closing it as Android does runs no clean-up of the app.
import { drizzle } from 'drizzle-orm/better-sqlite3';
import { migrate } from 'drizzle-orm/better-sqlite3/migrator';
import Database from 'better-sqlite3';
import type { Repository } from '../../src/data/repository';
import { createServices, type Services } from '../../src/data/services';
import { createSqliteRepository, setSetting } from '../../src/data/sqliteRepository';
import type { Account } from '../../src/domain/types';

export const BUDGET = 'b1';
export type World = { db: any; repo: Repository; s: Services; cash: Account; dollars: Account; bank: Account };

/** A device database whose bytes can be taken at any moment, as they are on the disk when the app is killed. */
export function survivingDb() {
  let bytes: Buffer | null = null;
  const statements: string[] = [];
  const state = { db: null as any, statements, opened: 0 };
  return {
    state,
    /** What is on the disk now is what the next start finds. */
    freeze: () => void (bytes = state.db.$client.serialize()),
    async open() {
      const client = new Database(bytes ?? ':memory:', { verbose: (sql?: unknown) => void statements.push(String(sql)) });
      const db = drizzle(client);
      migrate(db, { migrationsFolder: './drizzle' });
      state.db = db;
      state.opened++;
      return db as any;
    },
    async destroy() {
      bytes = null;
    },
  };
}

export async function seedApp(db: any, settings: Record<string, string> = {}): Promise<World> {
  for (const [k, v] of Object.entries({ 'budget.id': BUDGET, 'lock.enabled': 'false', ...settings })) await setSetting(db, k, v);
  const repo = createSqliteRepository(db, BUDGET);
  const s = createServices(repo, () => 1_500_000);
  await s.seedBudget('Home', ['Groceries', 'Fuel']);
  await s.setManualRate('USD', 1_500_000);
  const account = (name: string, currency: 'IQD' | 'USD', type: 'cash' | 'card' = 'cash') => s.createAccount({ name, type, currency, startingBalance: 0 });
  return { db, repo, s, cash: await account('Cash', 'IQD'), dollars: await account('Dollars', 'USD'), bank: await account('Bank', 'IQD', 'card') };
}
