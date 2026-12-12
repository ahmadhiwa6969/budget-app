import Database from 'better-sqlite3';
import { drizzle } from 'drizzle-orm/better-sqlite3';
import { migrate } from 'drizzle-orm/better-sqlite3/migrator';
import { createSqliteRepository } from '../../src/data/sqliteRepository';
import { createServices } from '../../src/data/services';
import type { Category } from '../../src/domain/types';

async function setup() {
  const db = drizzle(new Database(':memory:'));
  migrate(db, { migrationsFolder: './drizzle' });
  const repo = createSqliteRepository(db, 'b1');
  const svc = createServices(repo, () => 1000);
  await svc.seedBudget('Home', ['Groceries', 'Rent']);
  return { repo, svc };
}
const cats = (repo: any) => repo.list('categories') as Promise<Category[]>;
const nullOut = async (repo: any, c: Category, patch: Partial<Category>) =>
  repo.upsert('categories', { ...c, ...patch });

describe('category looks', () => {
  it('new starter categories are created with looks', async () => {
    const { repo } = await setup();
    for (const c of await cats(repo)) {
      expect(c.icon).toBeTruthy();
      expect(c.color).toBeTruthy();
    }
  });

  it('createCategory applies the default look unless explicit', async () => {
    const { repo, svc } = await setup();
    const g = (await repo.list<any>('category_groups')).find((x: any) => x.name === 'Bills');
    const a = await svc.createCategory({ groupId: g.id, name: 'Zzz' });
    expect(a.icon).toBe('home');
    const b = await svc.createCategory({ groupId: g.id, name: 'Yyy', color: '#000000' });
    expect(b.color).toBe('#000000');
  });

  it('fillMissingLooks fills only null fields, returns the count, second run returns 0', async () => {
    const { repo, svc } = await setup();
    const all = await cats(repo);
    const rent = all.find((c) => c.name === 'Rent')!;
    const groc = all.find((c) => c.name === 'Groceries')!;
    await nullOut(repo, rent, { icon: null, color: '#123456' });
    await nullOut(repo, groc, { icon: 'star', color: null });
    expect(await svc.fillMissingLooks()).toBe(2);
    const after = await cats(repo);
    const r = after.find((c) => c.id === rent.id)!;
    const g = after.find((c) => c.id === groc.id)!;
    expect(r.color).toBe('#123456');
    expect(r.icon).toBe('home');
    expect(g.icon).toBe('star');
    expect(g.color).toBeTruthy();
    expect(await svc.fillMissingLooks()).toBe(0);
  });
  it('fillMissingLooks writes every changed row in one upsertMany (one statement on the web)', async () => {
    const { repo } = await setup();
    const all = await cats(repo);
    for (const c of all.slice(0, 3)) await nullOut(repo, c, { icon: null });
    const calls = { upsert: 0, upsertMany: [] as number[] };
    const wrap = (r: any): any => ({
      ...r,
      upsert: (t: string, row: any) => {
        if (t === 'categories') calls.upsert++;
        return r.upsert(t, row);
      },
      upsertMany: (t: string, rows: any[]) => {
        if (t === 'categories') calls.upsertMany.push(rows.length);
        return r.upsertMany(t, rows);
      },
    });
    const spied = { ...repo, transaction: (fn: any) => repo.transaction((tx: any) => fn(wrap(tx))) };
    expect(await createServices(spied as any, () => 1000).fillMissingLooks()).toBe(3);
    expect(calls).toEqual({ upsert: 0, upsertMany: [3] });
    expect((await cats(repo)).every((c) => c.icon && c.color)).toBe(true);
  });
});
