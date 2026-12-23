import Database from 'better-sqlite3';
import { drizzle } from 'drizzle-orm/better-sqlite3';
import { migrate } from 'drizzle-orm/better-sqlite3/migrator';
import type { FavouriteInput } from '../../src/data/favouriteServices';
import { createMemoryRepository } from '../../src/data/memoryRepository';
import type { Repository } from '../../src/data/repository';
import { createServices } from '../../src/data/services';
import { createSqliteRepository } from '../../src/data/sqliteRepository';
import { budgetSettingId } from '../../src/domain/budgetSettings';
import { type Favourite, FAVOURITE_PREFIX, favouriteValue, parseFavourites } from '../../src/domain/favourites';
import type { BudgetSetting } from '../../src/domain/types';

function sqlite(): Repository {
  const db = drizzle(new Database(':memory:'));
  migrate(db, { migrationsFolder: './drizzle' });
  return createSqliteRepository(db, 'b1');
}

describe.each<[string, () => Repository]>([
  ['sqlite', sqlite],
  ['memory', () => createMemoryRepository('b1')],
])('favourites on the %s repository', (_name, make) => {
  async function setup() {
    const repo = make();
    const svc = createServices(repo, () => 1_310_000);
    await svc.seedBudget('Home', ['Groceries']);
    const cash = await svc.createAccount({ name: 'Cash', type: 'cash', currency: 'IQD', startingBalance: 0 });
    const card = await svc.createAccount({ name: 'Card', type: 'card', currency: 'IQD', startingBalance: 0 });
    const usd = await svc.createAccount({ name: 'Dollars', type: 'cash', currency: 'USD', startingBalance: 0 });
    const input: FavouriteInput = {
      name: 'Taxi', mode: 'expense', amount: 3000, accountId: cash.id, payeeId: 'p1', categoryId: 'c1', memo: 'home',
    };
    const rows = () => repo.list<BudgetSetting>('budget_settings');
    const all = async () => parseFavourites(await rows());
    const names = async (mode = 'expense') => (await all()).filter((f) => f.mode === mode).map((f) => f.name);
    /** A row as another device could have written it. */
    const plant = (n: string, value: string) => {
      const key = FAVOURITE_PREFIX + n;
      return repo.upsert<BudgetSetting>('budget_settings', { id: budgetSettingId('b1', key), key, value });
    };
    const plantFav = (name: string, sort: number, over: Partial<Favourite> = {}) =>
      plant(name, favouriteValue({ ...input, name, sort, ...over }));
    /** How many commits wrote something while fn runs (these services write one table). */
    const commits = async (fn: () => Promise<unknown>) => {
      let n = 0;
      const off = repo.onChange(() => n++);
      await fn();
      off();
      return n;
    };
    return { repo, svc, cash, card, usd, input, rows, all, names, plant, plantFav, commits };
  }

  describe('saveFavourite', () => {
    test('writes one row with the id of its key', async () => {
      const { svc, input, rows, all } = await setup();
      const saved = await svc.saveFavourite({ ...input, name: '  Taxi ', memo: ' ' });
      const [row, ...rest] = await rows();
      expect(rest).toEqual([]);
      expect(row.key).toMatch(/^favourite:[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$/);
      expect(row.id).toBe(budgetSettingId('b1', row.key));
      expect(saved).toEqual({ ...input, memo: null, id: row.id, sort: 0 });
      expect(await all()).toEqual([saved]);
    });

    test('a new one goes last in its mode; the same name twice is allowed', async () => {
      const { svc, input, plantFav, all, names } = await setup();
      await plantFav('Bread', 7);
      await plantFav('Shop', 40, { mode: 'income' });
      await svc.saveFavourite(input);
      await svc.saveFavourite({ ...input, amount: 5000 });
      expect(await names()).toEqual(['Bread', 'Taxi', 'Taxi']);
      expect((await all()).filter((f) => f.name === 'Taxi').map((f) => f.amount)).toEqual([3000, 5000]);
    });

    test('the largest sort in store does not make the new favourite unreadable', async () => {
      const { svc, input, plantFav, all } = await setup();
      await plantFav('Bread', Number.MAX_SAFE_INTEGER);
      const saved = await svc.saveFavourite(input);
      expect(await all()).toContainEqual(saved);
    });

    test('refuses an empty name, a bad amount and an unknown account', async () => {
      const { svc, input, rows } = await setup();
      await expect(svc.saveFavourite({ ...input, name: '  ' })).rejects.toThrow('Enter a name');
      for (const amount of [0, -1, 1.5, NaN, 2 ** 53])
        await expect(svc.saveFavourite({ ...input, amount })).rejects.toThrow('Invalid amount');
      await expect(svc.saveFavourite({ ...input, accountId: 'none' })).rejects.toThrow('Account not found');
      expect(await rows()).toEqual([]);
    });

    test('at most 30 of both modes; deleted and unreadable rows do not count', async () => {
      const { svc, input, plant, plantFav, all } = await setup();
      await plant('bad', 'nope');
      await svc.deleteFavourite((await plantFav('gone', 0)).id);
      for (let i = 0; i < 29; i++) await plantFav(`f${i}`, i, { mode: i % 2 ? 'income' : 'expense' });
      const last = await svc.saveFavourite(input);
      await expect(svc.saveFavourite(input)).rejects.toThrow('You have 30 favourites. Delete one to add another.');
      expect(await all()).toHaveLength(30);
      await svc.deleteFavourite(last.id);
      await expect(svc.saveFavourite(input)).resolves.toMatchObject({ name: 'Taxi' });
    });

    test('two saves at once do not pass the limit', async () => {
      const { svc, input, plantFav, all } = await setup();
      for (let i = 0; i < 29; i++) await plantFav(`f${i}`, i);
      const done = await Promise.allSettled([svc.saveFavourite(input), svc.saveFavourite(input)]);
      expect(done.map((r) => r.status)).toEqual(['fulfilled', 'rejected']);
      expect(await all()).toHaveLength(30);
    });
  });

  describe('updateFavourite', () => {
    test('changes only what the patch gives, on the same row', async () => {
      const { svc, input, card, rows, all } = await setup();
      const f = await svc.saveFavourite(input);
      const key = (await rows())[0].key;
      const saved = await svc.updateFavourite(f.id, { name: ' Cab ', amount: null, accountId: card.id, memo: undefined });
      expect(saved).toEqual({ ...f, name: 'Cab', amount: null, accountId: card.id });
      expect(await all()).toEqual([saved]);
      expect(await rows()).toMatchObject([{ id: f.id, key }]);
    });

    test('an account in another currency clears the amount, unless the patch gives one', async () => {
      const { svc, input, card, usd } = await setup();
      const f = await svc.saveFavourite(input);
      expect(await svc.updateFavourite(f.id, { accountId: card.id })).toMatchObject({ amount: 3000 });
      expect(await svc.updateFavourite(f.id, { accountId: usd.id })).toMatchObject({ accountId: usd.id, amount: null });
      const g = await svc.saveFavourite(input);
      expect(await svc.updateFavourite(g.id, { accountId: usd.id, amount: 1250 })).toMatchObject({ amount: 1250 });
    });

    test('a favourite whose account is gone can be renamed; a new account clears its amount', async () => {
      const { svc, input, repo, cash, card } = await setup();
      const f = await svc.saveFavourite(input);
      await repo.softDelete('accounts', cash.id);
      expect(await svc.updateFavourite(f.id, { name: 'Cab' })).toMatchObject({ name: 'Cab', amount: 3000 });
      expect(await svc.updateFavourite(f.id, { accountId: card.id })).toMatchObject({ amount: null });
    });

    test('a stored account id that is not a uuid can be replaced, also where the database refuses to look it up', async () => {
      const { repo, plantFav, card } = await setup();
      // Postgres (the web) rejects a lookup by anything but a uuid.
      const strict = (r: Repository): Repository => ({
        ...r,
        async get<T>(table: Parameters<Repository['get']>[0], id: string): Promise<T | null> {
          if (!/^[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$/.test(id)) throw new Error('invalid input syntax for type uuid');
          return r.get<T>(table, id);
        },
        transaction: (fn) => r.transaction((tx) => fn(strict(tx))),
      });
      const svc = createServices(strict(repo), () => 1_310_000);
      for (const accountId of ['old', '']) {
        const row = await plantFav(`x${accountId}`, 0, { accountId });
        expect(await svc.updateFavourite(row.id, { accountId: card.id })).toMatchObject({ accountId: card.id, amount: null });
      }
    });

    test('refuses an empty name, a bad amount and an unknown account', async () => {
      const { svc, input, all } = await setup();
      const f = await svc.saveFavourite(input);
      await expect(svc.updateFavourite(f.id, { name: '' })).rejects.toThrow('Enter a name');
      await expect(svc.updateFavourite(f.id, { amount: 0 })).rejects.toThrow('Invalid amount');
      await expect(svc.updateFavourite(f.id, { accountId: 'none' })).rejects.toThrow('Account not found');
      expect(await all()).toEqual([f]);
    });
  });

  describe('deleteFavourite', () => {
    test('marks the row deleted', async () => {
      const { svc, input, repo, all } = await setup();
      const f = await svc.saveFavourite(input);
      await svc.deleteFavourite(f.id);
      expect(await all()).toEqual([]);
      expect(await repo.getIncludingDeleted('budget_settings', f.id)).toMatchObject({ deleted: true });
    });
  });

  test('a deleted, unreadable, missing or other row is never written', async () => {
    const { svc, repo, plant, plantFav, commits } = await setup();
    const gone = await plantFav('gone', 0);
    await repo.softDelete('budget_settings', gone.id);
    const bad = await plant('bad', JSON.stringify({ v: 2, name: 'Later' }));
    const bill = await svc.setBudgetSetting('bill-dismissed:x', '1');
    await plantFav('ok', 1);
    const stored = () => Promise.all([gone, bad, bill].map((r) => repo.getIncludingDeleted('budget_settings', r.id)));
    const before = await stored();
    const n = await commits(async () => {
      for (const id of [gone.id, bad.id, bill.id, 'none']) {
        await expect(svc.updateFavourite(id, { name: 'X' })).rejects.toThrow('Favourite not found');
        await expect(svc.moveFavourite(id, 'down')).rejects.toThrow('Favourite not found');
        await expect(svc.deleteFavourite(id)).rejects.toThrow('Favourite not found');
      }
    });
    expect(n).toBe(0);
    expect(await stored()).toEqual(before);
  });

  test('an update that waits behind a delete does not bring the favourite back', async () => {
    const { svc, input, all } = await setup();
    const f = await svc.saveFavourite(input);
    const [, update] = await Promise.allSettled([svc.deleteFavourite(f.id), svc.updateFavourite(f.id, { name: 'X' })]);
    expect(update.status).toBe('rejected');
    expect(await all()).toEqual([]);
  });

  describe('moveFavourite', () => {
    test.each<[string, number[]]>([
      ['in sequence', [0, 1, 2, 3]],
      ['with gaps', [-4, 3, 10, 500]],
      ['all equal', [5, 5, 5, 5]],
      ['equal at the start', [0, 0, 1, 2]],
      ['equal in the middle', [0, 1, 1, 2]],
      ['equal at the end', [0, 1, 2, 2]],
    ])('moves exactly one place: %s', async (_case, sorts) => {
      const start = ['A', 'B', 'C', 'D'];
      for (let i = 0; i < 4; i++)
        for (const dir of ['up', 'down'] as const) {
          const { svc, plantFav, names } = await setup();
          const ids: string[] = [];
          for (let k = 0; k < 4; k++) ids.push((await plantFav(start[k], sorts[k])).id);
          await svc.moveFavourite(ids[i], dir);
          const want = [...start];
          const to = dir === 'up' ? i - 1 : i + 1;
          if (to >= 0 && to < 4) [want[i], want[to]] = [want[to], want[i]];
          expect(await names()).toEqual(want);
        }
    });

    test('steps past favourites of the other mode, which stay as they are', async () => {
      const { svc, repo, plantFav, names } = await setup();
      await plantFav('A', 0);
      const other = await plantFav('Shop', 1, { mode: 'income' });
      const c = await plantFav('C', 2);
      await svc.moveFavourite(c.id, 'up');
      expect(await names()).toEqual(['C', 'A']);
      expect(await repo.get('budget_settings', other.id)).toEqual(other);
    });

    test('writes only the two rows that change places, in one commit', async () => {
      const { svc, repo, plantFav, commits } = await setup();
      const [a, b, c] = [await plantFav('A', 0), await plantFav('B', 4), await plantFav('C', 9)];
      expect(await commits(() => svc.moveFavourite(c.id, 'up'))).toBe(1);
      expect(await repo.get('budget_settings', a.id)).toEqual(a);
      expect((await repo.get<BudgetSetting>('budget_settings', b.id))!.updatedAt > b.updatedAt).toBe(true);
    });

    test('at the end nothing is written', async () => {
      const { svc, plantFav, commits } = await setup();
      const [a, b] = [await plantFav('A', 1), await plantFav('B', 1)];
      expect(await commits(() => svc.moveFavourite(a.id, 'up'))).toBe(0);
      expect(await commits(() => svc.moveFavourite(b.id, 'down'))).toBe(0);
    });

    test('an unreadable row is neither counted as a place nor written', async () => {
      const { svc, repo, plant, plantFav, names } = await setup();
      await plantFav('A', 1);
      const bad = await plant('bad', JSON.stringify({ v: 2, name: 'Aa', sort: 1 }));
      const b = await plantFav('B', 1);
      await svc.moveFavourite(b.id, 'up');
      expect(await names()).toEqual(['B', 'A']);
      expect(await repo.get('budget_settings', bad.id)).toEqual(bad);
    });
  });
});
