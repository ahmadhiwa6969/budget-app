import { type Repository, UNDONE_FLAG } from '../../src/data/repository';
import { budgetSettingId } from '../../src/domain/budgetSettings';
import type { Account, Assignment, Budget, BudgetSetting, Category, Payee, ScheduledTransaction, Transaction } from '../../src/domain/types';

/** An id for a short name, for Postgres takes nothing else. */
const uid = (name: string) => `aaaaaaaa-0000-4000-8000-${[...name].map((c) => c.charCodeAt(0).toString(16)).join('').padStart(12, '0')}`;
export const CONTRACT_BUDGET = uid('b1');
const editableOf = ({ updatedAt: _u, deleted: _d, budgetId: _b, ...rest }: Account) => rest;
const acct = { name: 'Cash', type: 'cash', currency: 'IQD', closed: false, sort: 0, icon: null } as const;

/**
 * Behaviour every Repository must share with the SQLite reference (src/data/sqliteRepository.ts).
 * `make` returns a fresh, empty repository for budget CONTRACT_BUDGET.
 */
export function describeRepositoryContract(name: string, make: () => Repository | Promise<Repository>) {
  describe(`${name}: Repository contract`, () => {
    test('upsert stamps id, budgetId, deleted and an ISO updatedAt; get reads it back', async () => {
      const repo = await make();
      const a = await repo.upsert<Account>('accounts', { ...acct });
      expect(a.id).toMatch(/^[0-9a-f-]{36}$/);
      expect(a.budgetId).toBe(CONTRACT_BUDGET);
      expect(a.deleted).toBe(false);
      expect(new Date(a.updatedAt).toISOString()).toBe(a.updatedAt);
      expect(await repo.get<Account>('accounts', a.id)).toEqual(a);
      expect(await repo.get<Account>('accounts', uid('gone'))).toBeNull();
      const b = await repo.upsert<Account>('accounts', { ...acct, id: a.id, name: 'Wallet' });
      expect(b.id).toBe(a.id);
      expect(await repo.list<Account>('accounts')).toEqual([b]);
    });

    test('passed sync fields are ignored; the budget row always gets the repo budget id', async () => {
      const repo = await make();
      const a = await repo.upsert<Account>('accounts', {
        ...acct,
        budgetId: 'other',
        deleted: true,
        updatedAt: '2000-01-01T00:00:00.000Z',
      } as any);
      expect(a).toMatchObject({ budgetId: CONTRACT_BUDGET, deleted: false });
      expect(a.updatedAt > '2000-01-01T00:00:00.000Z').toBe(true);
      const b = await repo.upsert<Budget>('budgets', { name: 'Home', baseCurrency: 'IQD' });
      expect(b.id).toBe(CONTRACT_BUDGET);
    });

    test('omitted columns read back as their defaults or null', async () => {
      const repo = await make();
      const t = await repo.upsert<Transaction>('transactions', {
        accountId: uid('a'), date: '2026-12-01', amount: -5, amountIqd: -5,
      } as any);
      expect(t).toMatchObject({
        kind: 'normal', cleared: 'uncleared', approved: true, rateMilli: 1000, categorySource: 'manual',
        categoryId: null, payeeId: null, name: null, flag: null, time: null,
      });
      expect(await repo.list<Transaction>('transactions', { categoryId: null })).toHaveLength(1);
    });

    test('upsert of a spread row advances updatedAt', async () => {
      const repo = await make();
      const a = await repo.upsert<Account>('accounts', { ...acct });
      const b = await repo.upsert<Account>('accounts', { ...a, name: 'X' });
      expect(b.updatedAt > a.updatedAt).toBe(true);
      expect(b.name).toBe('X');
    });

    test('softDelete hides the row from list and get', async () => {
      const repo = await make();
      const a = await repo.upsert<Account>('accounts', { ...acct });
      await repo.softDelete('accounts', a.id);
      expect(await repo.list<Account>('accounts')).toEqual([]);
      expect(await repo.get<Account>('accounts', a.id)).toBeNull();
    });

    test('softDeleteMany deletes several rows at once, each stamped past itself, and tells once', async () => {
      const repo = await make();
      const [a, b, c] = await repo.upsertMany<Account>('accounts', ['A', 'B', 'C'].map((name) => ({ ...acct, name })));
      const seen: string[] = [];
      repo.onChange((t) => seen.push(t));
      await repo.softDeleteMany('accounts', []);
      expect(seen).toEqual([]);
      await repo.softDeleteMany('accounts', [a.id, c.id]);
      expect(seen).toEqual(['accounts']);
      expect(await repo.list<Account>('accounts')).toEqual([b]);
      for (const row of [a, c]) {
        const gone = (await repo.getIncludingDeleted<Account>('accounts', row.id))!;
        expect(gone).toEqual({ ...row, deleted: true, updatedAt: gone.updatedAt });
        expect(gone.updatedAt > row.updatedAt).toBe(true);
      }
      await expect(
        repo.transaction(async (tx) => {
          await tx.softDeleteMany('accounts', [b.id]);
          throw new Error('boom');
        }),
      ).rejects.toThrow('boom');
      expect(await repo.list<Account>('accounts')).toEqual([b]);
    });

    test('updateMany writes only the given columns of the live rows, stamps each past itself, and tells once', async () => {
      const repo = await make();
      const input = Array.from({ length: 4 }, (_, i) => ({ accountId: uid('a'), date: '2026-12-01', amount: -i - 1, amountIqd: -i - 1, name: `n${i}`, approved: false }));
      const rows = await repo.upsertMany<Transaction>('transactions', input as any);
      const [a, b, c, gone] = rows;
      await repo.softDelete('transactions', gone.id);
      const dead = await repo.getIncludingDeleted<Transaction>('transactions', gone.id);
      const seen: string[] = [];
      repo.onChange((t) => seen.push(t));
      await repo.updateMany<Transaction>('transactions', [], { approved: true });
      expect(seen).toEqual([]);
      await repo.updateMany<Transaction>('transactions', [a.id, c.id, gone.id], { categoryId: uid('food'), approved: true });
      expect(seen).toEqual(['transactions']);
      for (const row of [a, c]) {
        const now = (await repo.get<Transaction>('transactions', row.id))!;
        expect(now).toEqual({ ...row, categoryId: uid('food'), approved: true, updatedAt: now.updatedAt });
        expect(now.updatedAt > row.updatedAt).toBe(true);
      }
      expect(await repo.get<Transaction>('transactions', b.id)).toEqual(b);
      expect(await repo.getIncludingDeleted<Transaction>('transactions', gone.id)).toEqual(dead);
      await expect(
        repo.transaction(async (tx) => {
          await tx.updateMany<Transaction>('transactions', [b.id], { categoryId: null, approved: true });
          throw new Error('boom');
        }),
      ).rejects.toThrow('boom');
      expect(await repo.get<Transaction>('transactions', b.id)).toEqual(b);
    });

    test('listIn gives the live rows with one of the values, also more of them than a request takes', async () => {
      const repo = await make();
      const payment = (accountId: string) => ({ accountId, date: '2026-12-01', amount: -5, amountIqd: -5 }) as any;
      const rows = await repo.upsertMany<Transaction>('transactions', Array.from({ length: 450 }, (_, i) => payment(uid(`a${i}`))));
      expect(await repo.listIn<Transaction>('transactions', 'id', [])).toEqual([]);
      await repo.softDelete('transactions', rows[0].id);
      const ids = async (column: 'id' | 'accountId', values: string[]) => (await repo.listIn<Transaction>('transactions', column, values)).map((r) => r.id).sort();
      expect(await ids('id', [...rows.map((r) => r.id), uid('gone')])).toEqual(rows.slice(1).map((r) => r.id).sort());
      expect(await ids('accountId', ['a0', 'a7', 'a449', 'a7'].map(uid))).toEqual([rows[7].id, rows[449].id].sort());
      await repo.transaction(async (tx) => {
        await tx.softDelete('transactions', rows[7].id);
        expect(await tx.listIn<Transaction>('transactions', 'accountId', [uid('a7')])).toEqual([]);
      });
    });

    test('upsertMany of many rows: each is stamped past what is stored, keeps the columns that are not given, and tells once', async () => {
      const repo = await make();
      const input = Array.from({ length: 600 }, (_, i) => ({ accountId: uid('a'), date: '2026-12-01', amount: -i - 1, amountIqd: -i - 1, name: i % 2 ? `n${i} "ك" '` : null }));
      const first = await repo.upsertMany<Transaction>('transactions', input as any);
      expect(first.map((r) => [r.amount, r.name, r.approved, r.rateMilli, r.deleted])).toEqual(input.map((r) => [r.amount, r.name, true, 1000, false]));
      const seen: string[] = [];
      repo.onChange((t) => seen.push(t));
      const second = await repo.upsertMany<Transaction>('transactions', first.map((r) => ({ id: r.id, accountId: uid('a'), date: r.date, amount: r.amount, amountIqd: r.amountIqd, approved: false })) as any);
      expect(seen).toEqual(['transactions']);
      expect(second.map(({ updatedAt: _u, ...r }) => r)).toEqual(first.map(({ updatedAt: _u, ...r }) => ({ ...r, approved: false })));
      second.forEach((r, i) => expect(r.updatedAt > first[i].updatedAt).toBe(true));
      expect(await repo.list('transactions')).toHaveLength(600);
      // Rows that don't give the same columns.
      const [a, b] = await repo.upsertMany<Transaction>('transactions', [{ ...input[0], id: first[0].id, name: 'x' }, { ...input[1], id: first[1].id, flag: 'flag' }] as any);
      expect([a.name, a.flag, b.name, b.flag]).toEqual(['x', null, first[1].name, 'flag']);
      const rule = { freq: 'month', every: 1 } as const;
      const plan = { accountId: uid('a'), transferAccountId: null, categoryId: null, payeeId: null, name: null, amount: -1, rule, anchorDay: 1, startDate: '2027-01-01', endDate: null, maxCount: null, enteredCount: 0, nextDate: '2027-01-01', remind: true };
      expect(await repo.upsertMany<ScheduledTransaction>('scheduled_transactions', [plan, { ...plan, remind: false }])).toMatchObject([{ rule, remind: true }, { rule, remind: false }]);
    });

    test('getIncludingDeleted returns soft-deleted rows; get does not', async () => {
      const repo = await make();
      const a = await repo.upsert<Account>('accounts', { ...acct });
      expect(await repo.getIncludingDeleted<Account>('accounts', a.id)).toEqual(a);
      await repo.softDelete('accounts', a.id);
      expect(await repo.get<Account>('accounts', a.id)).toBeNull();
      expect(await repo.getIncludingDeleted<Account>('accounts', a.id)).toMatchObject({ id: a.id, name: 'Cash', deleted: true });
      expect(await repo.getIncludingDeleted<Account>('accounts', uid('gone'))).toBeNull();
      // Inside a transaction it sees the transaction's own writes.
      await repo.transaction(async (tx) => {
        const b = await tx.upsert<Account>('accounts', { ...acct, name: 'B' });
        await tx.softDelete('accounts', b.id);
        expect(await tx.getIncludingDeleted<Account>('accounts', b.id)).toMatchObject({ deleted: true });
      });
    });

    test('scheduled_transactions round-trips rule JSON, remind and nullable columns', async () => {
      const repo = await make();
      const s = await repo.upsert<ScheduledTransaction>('scheduled_transactions', {
        accountId: uid('a'), transferAccountId: null, categoryId: null, payeeId: null, name: 'Rent', amount: -400_000,
        rule: { freq: 'month', every: 1 }, anchorDay: 31, startDate: '2027-01-31', endDate: null, maxCount: null,
        enteredCount: 0, nextDate: '2027-01-31', remind: true,
      });
      expect(await repo.get('scheduled_transactions', s.id)).toEqual(s);
      expect(s).toMatchObject({ rule: { freq: 'month', every: 1 }, remind: true, endDate: null, maxCount: null });
      expect(await repo.list<ScheduledTransaction>('scheduled_transactions', { remind: true })).toEqual([s]);
    });

    test('budget_settings round-trips with a caller-chosen id', async () => {
      const repo = await make();
      const id = budgetSettingId('b', 'k');
      const s = await repo.upsert<BudgetSetting>('budget_settings', { id, key: 'k', value: '1' });
      expect(s).toMatchObject({ id, key: 'k', value: '1', deleted: false });
      expect(await repo.get('budget_settings', id)).toEqual(s);
      const s2 = await repo.upsert<BudgetSetting>('budget_settings', { id, key: 'k', value: '2' });
      expect(await repo.list<BudgetSetting>('budget_settings')).toEqual([s2]);
      expect(s2.value).toBe('2');
    });

    test('transactions.scheduleId defaults to null', async () => {
      const repo = await make();
      const t = await repo.upsert<Transaction>('transactions', {
        accountId: uid('a'), date: '2026-12-01', amount: -5, amountIqd: -5,
      } as any);
      expect(t.scheduleId).toBeNull();
      const u = await repo.upsert<Transaction>('transactions', { ...t, scheduleId: uid('s1') } as any);
      expect((await repo.get<Transaction>('transactions', u.id))!.scheduleId).toBe(uid('s1'));
      expect(await repo.list<Transaction>('transactions', { scheduleId: uid('s1') })).toHaveLength(1);
    });

    test('assignment upsert by (category, month) replaces, not duplicates', async () => {
      const repo = await make();
      const first = await repo.upsert<Assignment>('assignments', { categoryId: uid('c'), month: '2026-12', amountIqd: 5 });
      const second = await repo.upsert<Assignment>('assignments', { categoryId: uid('c'), month: '2026-12', amountIqd: 9 });
      expect(second.id).toBe(first.id);
      await repo.upsert<Assignment>('assignments', { categoryId: uid('c'), month: '2027-01', amountIqd: 1 });
      const rows = await repo.list<Assignment>('assignments', { categoryId: uid('c'), month: '2026-12' });
      expect(rows).toHaveLength(1);
      expect(rows[0].amountIqd).toBe(9);
      // A deleted assignment is not reused.
      await repo.softDelete('assignments', first.id);
      const third = await repo.upsert<Assignment>('assignments', { categoryId: uid('c'), month: '2026-12', amountIqd: 2 });
      expect(third.id).not.toBe(first.id);
    });

    test('transaction() rolls back on throw and notifies once per table only on commit', async () => {
      const repo = await make();
      const seen: string[] = [];
      repo.onChange((t) => seen.push(t));
      const kept = await repo.upsert<Account>('accounts', { ...acct, name: 'Kept' });
      seen.length = 0;
      await expect(
        repo.transaction(async (tx) => {
          await tx.upsert<Account>('accounts', { ...acct });
          await tx.upsert<Account>('accounts', { ...kept, name: 'Changed' });
          await tx.softDelete('accounts', kept.id);
          throw new Error('boom');
        }),
      ).rejects.toThrow('boom');
      expect(await repo.list<Account>('accounts')).toEqual([kept]);
      expect(seen).toEqual([]);
      const result = await repo.transaction(async (tx) => {
        await tx.upsert<Account>('accounts', { ...acct });
        await tx.upsert<Account>('accounts', { ...acct, name: 'B' });
        expect(await tx.list<Account>('accounts')).toHaveLength(3); // tx sees its own writes
        return 'ok';
      });
      expect(result).toBe('ok');
      expect(await repo.list<Account>('accounts')).toHaveLength(3);
      expect(seen).toEqual(['accounts']);
    });

    test('onChange unsubscribe, list filters, JSON target', async () => {
      const repo = await make();
      const seen: string[] = [];
      const off = repo.onChange((t) => seen.push(t));
      const c = await repo.upsert<Category>('categories', {
        groupId: uid('g'), name: 'Rent', sort: 0, hidden: false, icon: null, color: null,
        systemKey: null, target: { type: 'monthly', amount: 500000 },
      });
      expect((await repo.get<Category>('categories', c.id))!.target).toEqual({ type: 'monthly', amount: 500000 });
      expect(await repo.list<Category>('categories', { hidden: true })).toEqual([]);
      expect(await repo.list<Category>('categories', { systemKey: null })).toHaveLength(1);
      expect(await repo.list<Category>('categories', { name: 'Rent', systemKey: undefined })).toHaveLength(1);
      off();
      await repo.softDelete('categories', c.id);
      expect(seen).toEqual(['categories']);
    });

    test('concurrent outer upsert queues behind an in-flight transaction', async () => {
      const repo = await make();
      const order: string[] = [];
      const tx = repo.transaction(async (t) => {
        await t.upsert<Account>('accounts', { ...acct, name: 'T' });
        await new Promise((r) => setTimeout(r, 20));
        order.push('tx-end');
      });
      await new Promise((r) => setTimeout(r, 5));
      const outer = repo.upsert<Account>('accounts', { ...acct, name: 'O' }).then(() => order.push('outer'));
      await Promise.all([tx, outer]);
      expect(order).toEqual(['tx-end', 'outer']);
      expect((await repo.list<Account>('accounts')).map((a) => a.name).sort()).toEqual(['O', 'T']);
    });

    test('upsertMany writes rows with upsert semantics, atomically, and notifies once', async () => {
      const repo = await make();
      const seen: string[] = [];
      repo.onChange((t) => seen.push(t));
      const kept = await repo.upsert<Account>('accounts', { ...acct, name: 'Kept' });
      seen.length = 0;
      const saved = await repo.upsertMany<Account>('accounts', [
        { ...acct, name: 'A', id: '01900000-0000-7000-8000-00000000000a' },
        { ...editableOf(kept), name: 'Renamed' },
        { ...acct, name: 'B' },
      ]);
      expect(saved.map((a) => a.name)).toEqual(['A', 'Renamed', 'B']);
      expect(saved[0].id).toBe('01900000-0000-7000-8000-00000000000a');
      expect(saved[1].id).toBe(kept.id);
      expect(saved[1].updatedAt > kept.updatedAt).toBe(true);
      expect(saved.every((a) => a.budgetId === CONTRACT_BUDGET && !a.deleted)).toBe(true);
      expect((await repo.list<Account>('accounts')).map((a) => a.name).sort()).toEqual(['A', 'B', 'Renamed']);
      expect(seen).toEqual(['accounts']);
      expect(await repo.upsertMany<Account>('accounts', [])).toEqual([]);
      // Inside a transaction it joins it: a throw rolls every row back.
      await expect(
        repo.transaction(async (tx) => {
          await tx.upsertMany<Account>('accounts', [{ ...acct, name: 'X' }, { ...acct, name: 'Y' }]);
          throw new Error('boom');
        }),
      ).rejects.toThrow('boom');
      expect(await repo.list<Account>('accounts')).toHaveLength(3);
    });

    test('existingIds returns live and soft-deleted ids, not missing ones', async () => {
      const repo = await make();
      const a = await repo.upsert<Payee>('payees', { id: 'aaaaaaaa-0000-4000-8000-000000000001', name: 'A', defaultCategoryId: null });
      const b = await repo.upsert<Payee>('payees', { id: 'aaaaaaaa-0000-4000-8000-000000000002', name: 'B', defaultCategoryId: null });
      await repo.softDelete('payees', b.id);
      expect(await repo.existingIds('payees', [a.id, b.id, 'aaaaaaaa-0000-4000-8000-000000000003'])).toEqual(new Set([a.id, b.id]));
      expect(await repo.existingIds('payees', [])).toEqual(new Set());
      // Another table with the same ids knows nothing of them.
      expect(await repo.existingIds('accounts', [a.id])).toEqual(new Set());
    });

    test('existingIds can leave out the payments that a restore took away', async () => {
      const repo = await make();
      const row = { accountId: 'aaaaaaaa-0000-4000-8000-0000000000aa', date: '2026-12-01', time: null, amount: -1, amountIqd: -1, rateMilli: 1000, payeeId: null, categoryId: null,
        name: null, kind: 'normal', transferPeerId: null, transferAccountId: null, cleared: 'cleared', approved: true, categorySource: 'manual', scheduleId: null } as const;
      const ids: string[] = [];
      for (const flag of [UNDONE_FLAG, null, 'flag', UNDONE_FLAG]) ids.push((await repo.upsert<Transaction>('transactions', { ...row, flag })).id);
      for (const id of ids.slice(0, 3)) await repo.softDelete('transactions', id);
      expect(await repo.existingIds('transactions', ids)).toEqual(new Set(ids));
      expect(await repo.existingIds('transactions', ids, { butUndone: true })).toEqual(new Set(ids.slice(1))); // the last one is live
    });

    test('two concurrent transactions serialize', async () => {
      const repo = await make();
      const order: string[] = [];
      const run = (n: string) =>
        repo.transaction(async (t) => {
          order.push(n + '-start');
          await t.upsert<Account>('accounts', { ...acct, name: n });
          await new Promise((r) => setTimeout(r, 10));
          order.push(n + '-end');
        });
      await Promise.all([run('a'), run('b')]);
      expect(order).toEqual(['a-start', 'a-end', 'b-start', 'b-end']);
    });
  });
}
