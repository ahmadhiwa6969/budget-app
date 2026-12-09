import type { SupabaseClient } from '@supabase/supabase-js';
import { createSupabaseRepository } from '../../src/data/supabaseRepository';
import type { Account, Assignment, Budget, Category } from '../../src/domain/types';

const BUDGET = '01900000-0000-7000-8000-0000000000a1';

type Call = { table: string; ops: [string, ...any[]][] };
type Reply = { data?: any; error?: { message: string } | null };

/** Records every query-builder chain; `respond` decides what each awaited chain returns. */
function fakeClient(respond: (c: Call) => Reply = () => ({ data: [] })) {
  const calls: Call[] = [];
  const client = {
    from(table: string) {
      const call: Call = { table, ops: [] };
      calls.push(call);
      const builder: any = new Proxy(
        {},
        {
          get(_t, prop: string) {
            if (prop === 'then') {
              return (ok: any, fail: any) => {
                const r = respond(call);
                return Promise.resolve({ data: r.data ?? null, error: r.error ?? null }).then(ok, fail);
              };
            }
            return (...args: any[]) => {
              call.ops.push([prop, ...args]);
              return builder;
            };
          },
        },
      );
      return builder;
    },
  };
  return { client: client as unknown as SupabaseClient, calls };
}

const op = (c: Call, name: string) => c.ops.find((o) => o[0] === name);
const ops = (c: Call, name: string) => c.ops.filter((o) => o[0] === name);
/** Echo an upserted row back as Postgres/PostgREST would (+00:00 offsets, server column). */
const echo = (c: Call): Reply => {
  const up = op(c, 'upsert');
  if (!up) return { data: [] };
  const row = up[1];
  return {
    data: {
      ...row,
      updated_at: row.updated_at.replace('Z', '+00:00'),
      server_updated_at: '2026-12-09T10:00:00.5+00:00',
    },
  };
};

const acct = { name: 'Cash', type: 'cash', currency: 'IQD', closed: false, sort: 0, icon: null } as const;

describe('supabaseRepository', () => {
  test('supabaseRepository.upsert sends snake_case with onConflict id', async () => {
    const { client, calls } = fakeClient(echo);
    const repo = createSupabaseRepository(client, BUDGET);
    const target = { type: 'monthly', amount: 50000 } as const;
    const saved = await repo.upsert<Category>('categories', {
      groupId: 'g1',
      name: 'Food',
      sort: 1,
      hidden: false,
      icon: null,
      color: null,
      systemKey: null,
      target,
    });
    expect(calls).toHaveLength(1);
    const [, row, opts] = op(calls[0], 'upsert')!;
    expect(calls[0].table).toBe('categories');
    expect(opts).toEqual({ onConflict: 'id' });
    expect(row).toEqual({
      id: expect.stringMatching(/^[0-9a-f-]{36}$/),
      budget_id: BUDGET,
      updated_at: expect.any(String),
      deleted: false,
      group_id: 'g1',
      name: 'Food',
      sort: 1,
      hidden: false,
      icon: null,
      color: null,
      system_key: null,
      target,
    });
    expect(new Date(row.updated_at).toISOString()).toBe(row.updated_at);
    // Returned row is camelCase, ISO-normalized, without server-only columns.
    expect(saved).toEqual({
      id: row.id,
      budgetId: BUDGET,
      updatedAt: row.updated_at,
      deleted: false,
      groupId: 'g1',
      name: 'Food',
      sort: 1,
      hidden: false,
      icon: null,
      color: null,
      systemKey: null,
      target,
    });
  });

  test('upsert stamps strictly increasing updatedAt and ignores passed meta', async () => {
    const { client, calls } = fakeClient(echo);
    const repo = createSupabaseRepository(client, BUDGET);
    const input = { ...acct, id: 'a1', updatedAt: '1999-01-01T00:00:00.000Z', deleted: true } as any;
    const a = await repo.upsert<Account>('accounts', input);
    const b = await repo.upsert<Account>('accounts', input);
    expect(a.deleted).toBe(false);
    expect(b.updatedAt > a.updatedAt).toBe(true);
    expect(op(calls[0], 'upsert')![1]).toMatchObject({ id: 'a1', deleted: false });
  });

  test('budgets row id is the budget id', async () => {
    const { client, calls } = fakeClient(echo);
    const repo = createSupabaseRepository(client, BUDGET);
    await repo.upsert<Budget>('budgets', { id: 'other', name: 'Home', baseCurrency: 'IQD' });
    expect(op(calls[0], 'upsert')![1]).toMatchObject({ id: BUDGET, budget_id: BUDGET, base_currency: 'IQD' });
  });

  test('assignment upsert reuses the live row id for (category, month)', async () => {
    const { client, calls } = fakeClient((c) =>
      op(c, 'upsert') ? echo(c) : { data: [{ id: 'existing' }] },
    );
    const repo = createSupabaseRepository(client, BUDGET);
    const saved = await repo.upsert<Assignment>('assignments', {
      categoryId: 'c1',
      month: '2026-12',
      amountIqd: 9,
    });
    expect(calls).toHaveLength(2);
    expect(ops(calls[0], 'eq')).toEqual(
      expect.arrayContaining([
        ['eq', 'budget_id', BUDGET],
        ['eq', 'category_id', 'c1'],
        ['eq', 'month', '2026-12'],
        ['eq', 'deleted', false],
      ]),
    );
    expect(saved.id).toBe('existing');
    expect(op(calls[1], 'upsert')![1]).toMatchObject({ id: 'existing', amount_iqd: 9 });
  });

  test('list filters deleted and budget, maps where to snake_case', async () => {
    const { client, calls } = fakeClient(() => ({
      data: [
        {
          id: 'a1',
          budget_id: BUDGET,
          updated_at: '2026-12-09T10:00:00.123+00:00',
          deleted: false,
          server_updated_at: '2026-12-09T10:00:01+00:00',
          name: 'Cash',
          type: 'cash',
          currency: 'IQD',
          closed: false,
          sort: 0,
          icon: null,
        },
      ],
    }));
    const repo = createSupabaseRepository(client, BUDGET);
    const rows = await repo.list<Account>('accounts', { currency: 'IQD', icon: null, sort: undefined });
    expect(calls[0].table).toBe('accounts');
    expect(ops(calls[0], 'eq')).toEqual(
      expect.arrayContaining([
        ['eq', 'deleted', false],
        ['eq', 'budget_id', BUDGET],
        ['eq', 'currency', 'IQD'],
      ]),
    );
    expect(ops(calls[0], 'is')).toEqual([['is', 'icon', null]]);
    expect(rows).toEqual([
      {
        id: 'a1',
        budgetId: BUDGET,
        updatedAt: '2026-12-09T10:00:00.123Z',
        deleted: false,
        name: 'Cash',
        type: 'cash',
        currency: 'IQD',
        closed: false,
        sort: 0,
        icon: null,
      },
    ]);
  });

  test('get returns null for missing or deleted rows', async () => {
    const { client, calls } = fakeClient(() => ({ data: null }));
    const repo = createSupabaseRepository(client, BUDGET);
    expect(await repo.get<Account>('accounts', 'a1')).toBeNull();
    expect(ops(calls[0], 'eq')).toEqual(
      expect.arrayContaining([
        ['eq', 'id', 'a1'],
        ['eq', 'deleted', false],
      ]),
    );
  });

  test('softDelete sends deleted = true with a fresh updated_at', async () => {
    const { client, calls } = fakeClient();
    const repo = createSupabaseRepository(client, BUDGET);
    const seen: string[] = [];
    repo.onChange((t) => seen.push(t));
    await repo.softDelete('accounts', 'a1');
    const [, patch] = op(calls[0], 'update')!;
    expect(patch).toEqual({ deleted: true, updated_at: expect.any(String) });
    expect(ops(calls[0], 'eq')).toEqual(expect.arrayContaining([['eq', 'id', 'a1']]));
    expect(seen).toEqual(['accounts']);
  });

  test('throws with the Supabase error message', async () => {
    const { client } = fakeClient(() => ({ error: { message: 'new row violates row-level security' } }));
    const repo = createSupabaseRepository(client, BUDGET);
    await expect(repo.list('accounts')).rejects.toThrow('new row violates row-level security');
    await expect(repo.upsert<Account>('accounts', { ...acct })).rejects.toThrow(/row-level security/);
  });

  test('transaction() notifies once per table after fn resolves', async () => {
    const { client } = fakeClient(echo);
    const repo = createSupabaseRepository(client, BUDGET);
    const seen: string[] = [];
    const off = repo.onChange((t) => seen.push(t));
    const result = await repo.transaction(async (tx) => {
      await tx.upsert<Account>('accounts', { ...acct });
      await tx.upsert<Account>('accounts', { ...acct });
      await tx.softDelete('payees', 'p1');
      expect(seen).toEqual([]);
      return 42;
    });
    expect(result).toBe(42);
    expect(seen.sort()).toEqual(['accounts', 'payees']);
    off();
    await repo.upsert<Account>('accounts', { ...acct });
    expect(seen).toHaveLength(2);
  });
});
