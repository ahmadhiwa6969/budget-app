/**
 * @jest-environment node
 */
import { createSqliteRepository, readOutbox } from '../../src/data/sqliteRepository';
import type { Budget } from '../../src/domain/types';
import { BUDGET, OTHER_BUDGET } from '../support/fullBudget';
import { type PgServer, pgServer, phone } from '../support/pgServer';

let server: PgServer;
beforeAll(async () => void (server = await pgServer()), 60_000);
beforeEach(() => server.restart(), 20_000);
afterAll(() => server.close());

test('a second budget row, left by a set-up that was tried again, does not stop the sync', async () => {
  const p = await phone(server, BUDGET);
  await createSqliteRepository(p.db, OTHER_BUDGET).upsert<Budget>('budgets', { name: 'First try', baseCurrency: 'IQD' });
  await p.services.seedBudget('Home', ['Rent']);
  expect(await p.sync()).toMatchObject({ status: 'idle' });
  expect((await server.rows('budgets')).map((b) => [b.id, b.name])).toEqual([[BUDGET, 'Home']]);
  expect(await readOutbox(p.db, 10)).toEqual([]);
  // A later change of the budget itself still goes out.
  await p.repo.upsert<Budget>('budgets', { name: 'Renamed', baseCurrency: 'IQD' });
  expect(await p.sync()).toMatchObject({ status: 'idle' });
  expect((await server.rows('budgets'))[0].name).toBe('Renamed');
  // The row stays on this phone: nothing reads it.
  expect((await p.repo.list<Budget>('budgets')).map((b) => b.id).sort()).toEqual([BUDGET, OTHER_BUDGET].sort());
});
