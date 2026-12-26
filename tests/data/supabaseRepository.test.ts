import type { SupabaseClient } from '@supabase/supabase-js';
import { createSupabaseRepository } from '../../src/data/supabaseRepository';
import type { Account, Assignment, Budget, Category, Transaction } from '../../src/domain/types';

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
/** The first recorded call that used `name` (e.g. the write after a stamp lookup). */
const callWith = (calls: Call[], name: string) => calls.find((c) => op(c, name))!;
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
    expect(op(callWith(calls, 'upsert'), 'upsert')![1]).toMatchObject({ id: 'a1', deleted: false });
  });

  test('budgets row id is the budget id', async () => {
    const { client, calls } = fakeClient(echo);
    const repo = createSupabaseRepository(client, BUDGET);
    await repo.upsert<Budget>('budgets', { id: 'other', name: 'Home', baseCurrency: 'IQD' });
    expect(op(callWith(calls, 'upsert'), 'upsert')![1]).toMatchObject({ id: BUDGET, budget_id: BUDGET, base_currency: 'IQD' });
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

  test('getIncludingDeleted queries by id and budget without a deleted filter', async () => {
    const stored = { id: 'a1', budget_id: BUDGET, updated_at: '2026-12-09T10:00:00+00:00', deleted: true, server_updated_at: 'x', name: 'Cash' };
    const { client, calls } = fakeClient(() => ({ data: stored }));
    const repo = createSupabaseRepository(client, BUDGET);
    expect(await repo.getIncludingDeleted<Account>('accounts', 'a1')).toEqual({
      id: 'a1', budgetId: BUDGET, updatedAt: '2026-12-09T10:00:00.000Z', deleted: true, name: 'Cash',
    });
    expect(calls[0].table).toBe('accounts');
    expect(ops(calls[0], 'eq')).toEqual([
      ['eq', 'id', 'a1'],
      ['eq', 'budget_id', BUDGET],
    ]);
    const missing = fakeClient(() => ({ data: null }));
    expect(await createSupabaseRepository(missing.client, BUDGET).getIncludingDeleted('accounts', 'nope')).toBeNull();
  });

  test('softDelete sends deleted = true with a fresh updated_at', async () => {
    const { client, calls } = fakeClient();
    const repo = createSupabaseRepository(client, BUDGET);
    const seen: string[] = [];
    repo.onChange((t) => seen.push(t));
    await repo.softDelete('accounts', 'a1');
    const write = callWith(calls, 'update');
    const [, patch] = op(write, 'update')!;
    expect(patch).toEqual({ deleted: true, updated_at: expect.any(String) });
    expect(ops(write, 'in')).toEqual([['in', 'id', ['a1']]]);
    expect(seen).toEqual(['accounts']);
  });

  test('softDeleteMany deletes all in one statement, past the newest stored stamp', async () => {
    const future = new Date(Date.now() + 3_600_000).toISOString();
    const { client, calls } = fakeClient((c) => (op(c, 'update') ? { data: null } : { data: [{ id: 't1', updated_at: '2026-01-01T00:00:00Z' }, { id: 't2', updated_at: future }] }));
    const repo = createSupabaseRepository(client, BUDGET);
    const seen: string[] = [];
    repo.onChange((t) => seen.push(t));
    await repo.softDeleteMany('transactions', []);
    expect(calls).toHaveLength(0);
    await repo.softDeleteMany('transactions', ['t1', 't2']);
    const writes = calls.filter((c) => op(c, 'update'));
    expect(writes).toHaveLength(1);
    const [, patch] = op(writes[0], 'update')!;
    expect(patch).toEqual({ deleted: true, updated_at: expect.any(String) });
    expect(patch.updated_at > future).toBe(true);
    expect(ops(writes[0], 'in')).toEqual([['in', 'id', ['t1', 't2']]]);
    expect(ops(writes[0], 'eq')).toEqual([['eq', 'budget_id', BUDGET]]);
    expect(seen).toEqual(['transactions']);
  });

  test('updateMany sends only the given columns, in one statement, for live rows', async () => {
    const future = new Date(Date.now() + 3_600_000).toISOString();
    const { client, calls } = fakeClient((c) => (op(c, 'update') ? { data: null } : { data: [{ id: 't1', updated_at: future }] }));
    const repo = createSupabaseRepository(client, BUDGET);
    await repo.updateMany<Transaction>('transactions', ['t1', 't2'], { categoryId: 'c', approved: true });
    const writes = calls.filter((c) => op(c, 'update'));
    expect(writes).toHaveLength(1);
    const [, patch] = op(writes[0], 'update')!;
    expect(patch).toEqual({ category_id: 'c', approved: true, updated_at: expect.any(String) });
    expect(patch.updated_at > future).toBe(true);
    expect(ops(writes[0], 'in')).toEqual([['in', 'id', ['t1', 't2']]]);
    expect(ops(writes[0], 'eq')).toEqual([['eq', 'budget_id', BUDGET], ['eq', 'deleted', false]]);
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

  test('list pages past the 1,000-row server cap until a short page', async () => {
    const all = Array.from({ length: 2500 }, (_, i) => ({
      id: `t${String(i).padStart(5, '0')}`,
      budget_id: BUDGET,
      updated_at: '2026-12-09T10:00:00.000+00:00',
      deleted: false,
    }));
    // Like hosted PostgREST: never more than 1000 rows per response, whatever was asked for.
    const { client, calls } = fakeClient((c) => {
      const range = op(c, 'range');
      const from = range ? range[1] : 0;
      const to = range ? range[2] : all.length - 1;
      return { data: all.slice(from, Math.min(to + 1, from + 1000)) };
    });
    const repo = createSupabaseRepository(client, BUDGET);
    const rows = await repo.list<{ id: string }>('transactions');
    expect(rows).toHaveLength(2500);
    expect(new Set(rows.map((r) => r.id)).size).toBe(2500);
    expect(calls).toHaveLength(3);
    expect(calls.map((c) => op(c, 'range'))).toEqual([
      ['range', 0, 999],
      ['range', 1000, 1999],
      ['range', 2000, 2999],
    ]);
    expect(calls.every((c) => op(c, 'order')?.[1] === 'id')).toBe(true);
  });

  test('updates stamp past a stored updatedAt from a clock that runs ahead', async () => {
    const future = new Date(Date.now() + 3_600_000).toISOString();
    const { client, calls } = fakeClient((c) =>
      op(c, 'upsert') ? echo(c) : op(c, 'update') ? { data: null } : { data: [{ id: 'a1', updated_at: future.replace('Z', '+00:00') }] },
    );
    const repo = createSupabaseRepository(client, BUDGET);
    const saved = await repo.upsert<Account>('accounts', { ...acct, id: 'a1' });
    expect(saved.updatedAt > future).toBe(true);
    await repo.softDelete('accounts', 'a1');
    const patch = op(callWith(calls, 'update'), 'update')![1];
    expect(patch.updated_at > saved.updatedAt).toBe(true);
  });

  test('upsertMany writes every row in one upsert statement', async () => {
    const { client, calls } = fakeClient((c) => {
      const up = op(c, 'upsert');
      return up ? { data: up[1].map((r: any) => ({ ...r, server_updated_at: 'x' })) } : { data: [] };
    });
    const repo = createSupabaseRepository(client, BUDGET);
    const seen: string[] = [];
    repo.onChange((t) => seen.push(t));
    const saved = await repo.upsertMany<Account>('accounts', [
      { ...acct, id: 'a1', name: 'A' },
      { ...acct, name: 'B' },
    ]);
    const writes = calls.filter((c) => op(c, 'upsert'));
    expect(writes).toHaveLength(1);
    const [, rows, opts] = op(writes[0], 'upsert')!;
    expect(opts).toEqual({ onConflict: 'id' });
    expect(rows).toHaveLength(2);
    expect(rows[0]).toMatchObject({ id: 'a1', name: 'A', budget_id: BUDGET, deleted: false });
    expect(saved.map((a) => a.name)).toEqual(['A', 'B']);
    expect(saved[1].id).toBe(rows[1].id);
    expect(seen).toEqual(['accounts']);
  });

  test('existingIds chunks 450 ids into 3 requests filtered by budget, without a deleted filter', async () => {
    const ids = Array.from({ length: 450 }, (_, i) => `id${i}`);
    const { client, calls } = fakeClient((c) => {
      const asked: string[] = op(c, 'in')![2];
      return { data: asked.filter((id) => Number(id.slice(2)) % 2 === 0).map((id) => ({ id })) };
    });
    const repo = createSupabaseRepository(client, BUDGET);
    const found = await repo.existingIds('transactions', ids);
    expect(found).toEqual(new Set(ids.filter((_, i) => i % 2 === 0)));
    expect(calls).toHaveLength(3);
    expect(calls.map((c) => op(c, 'in')![2].length)).toEqual([200, 200, 50]);
    for (const c of calls) {
      expect(c.table).toBe('transactions');
      expect(op(c, 'select')).toEqual(['select', 'id']);
      expect(ops(c, 'eq')).toEqual([['eq', 'budget_id', BUDGET]]);
      expect(op(c, 'in')![1]).toBe('id');
    }
    expect(await repo.existingIds('transactions', [])).toEqual(new Set());
    expect(calls).toHaveLength(3);
    await repo.existingIds('transactions', ['id1'], { butUndone: true });
    expect(op(calls[3], 'or')).toEqual(['or', 'deleted.eq.false,flag.is.null,flag.neq.undone']);
  });

  test('upsertMany of 500 caller-chosen ids looks up stamps in chunks of 200, then writes once', async () => {
    const { client, calls } = fakeClient((c) => {
      const up = op(c, 'upsert');
      return up ? { data: up[1] } : { data: [] };
    });
    const repo = createSupabaseRepository(client, BUDGET);
    const rows = Array.from({ length: 500 }, (_, i) => ({ id: `p${i}`, name: `P${i}`, defaultCategoryId: null }));
    await repo.upsertMany('payees', rows);
    const lookups = calls.filter((c) => op(c, 'in'));
    expect(lookups.map((c) => op(c, 'in')![2].length)).toEqual([200, 200, 100]);
    expect(lookups.every((c) => op(c, 'select')![1] === 'id, updated_at')).toBe(true);
    const writes = calls.filter((c) => op(c, 'upsert'));
    expect(writes).toHaveLength(1);
    expect(op(writes[0], 'upsert')![1]).toHaveLength(500);
  });

  test('listIn asks for 200 values at a time, and for the next page of each while there is one', async () => {
    const values = Array.from({ length: 250 }, (_, i) => `t${i}`);
    const { client, calls } = fakeClient((c) => {
      const [, from] = op(c, 'range')!;
      const isFirst = op(c, 'in')![2].length === 200;
      return { data: Array.from({ length: isFirst && from === 0 ? 1000 : 3 }, (_, i) => ({ id: `${isFirst}${from + i}`, updated_at: '2026-01-01T00:00:00Z' })) };
    });
    const repo = createSupabaseRepository(client, BUDGET);
    expect(await repo.listIn<{ transactionId: string }>('subtransactions', 'transactionId', [...values, 't1'])).toHaveLength(1006);
    expect(calls.map((c) => [op(c, 'in')![1], op(c, 'in')![2].length, op(c, 'range')![1]])).toEqual([['transaction_id', 200, 0], ['transaction_id', 200, 1000], ['transaction_id', 50, 0]]);
    for (const c of calls) expect(ops(c, 'eq')).toEqual([['eq', 'deleted', false], ['eq', 'budget_id', BUDGET]]);
    expect(await repo.listIn('subtransactions', 'id' as never, [])).toEqual([]);
    expect(calls).toHaveLength(3);
  });

  test('refresh() announces every table so views re-read', async () => {
    const { client } = fakeClient();
    const repo = createSupabaseRepository(client, BUDGET);
    const seen: string[] = [];
    repo.onChange((t) => seen.push(t));
    repo.refresh!();
    expect(seen).toEqual(expect.arrayContaining(['transactions', 'accounts', 'categories', 'assignments', 'rates']));
  });
});
