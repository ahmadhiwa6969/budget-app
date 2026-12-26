// How the web asks for rows. What it writes, and all else that both repositories do, is in webRepository.test.ts.
import type { SupabaseClient } from '@supabase/supabase-js';
import { createSupabaseRepository } from '../../src/data/supabaseRepository';
import type { Account } from '../../src/domain/types';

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

describe('supabaseRepository', () => {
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

  test('listIn asks for 200 values at a time, and for the next page of each while there is one', async () => {
    const values = Array.from({ length: 250 }, (_, i) => `t${i}`);
    const { client, calls } = fakeClient((c) => {
      const [, from] = op(c, 'range')!;
      const isFirst = op(c, 'in')![2].length === 200;
      return { data: Array.from({ length: isFirst && from === 0 ? 1000 : 3 }, (_, i) => ({ id: `${isFirst}${from + i}`, updated_at: '2026-01-01T00:00:00Z' })) };
    });
    const repo = createSupabaseRepository(client, BUDGET);
    expect(await repo.listIn<{ transactionId: string }>('subtransactions', 'transactionId', [...values, 't1'])).toHaveLength(1006);
    expect(calls.map((c) => [op(c, 'in')![1], op(c, 'in')![2].length, op(c, 'range')![1]])).toEqual([['transaction_id', 200, 0], ['transaction_id', 50, 0], ['transaction_id', 200, 1000]]);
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
