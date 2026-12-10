import { createMemoryRepository } from '../../src/data/memoryRepository';
import type { Account } from '../../src/domain/types';
import { CONTRACT_BUDGET, describeRepositoryContract } from '../support/repositoryContract';

describeRepositoryContract('memoryRepository', () => createMemoryRepository(CONTRACT_BUDGET));

describe('memoryRepository', () => {
  const acct = { name: 'Cash', type: 'cash', currency: 'IQD', closed: false, sort: 0, icon: null } as const;

  test('rows are copies: mutating a result or the input does not change the store', async () => {
    const repo = createMemoryRepository(CONTRACT_BUDGET);
    const input = { ...acct };
    const a = await repo.upsert<Account>('accounts', input);
    input.name = 'Changed' as any;
    a.name = 'Mutated';
    (await repo.list<Account>('accounts'))[0].name = 'Also mutated';
    expect((await repo.get<Account>('accounts', a.id))!.name).toBe('Cash');
  });

  test('separate repositories do not share data', async () => {
    const one = createMemoryRepository(CONTRACT_BUDGET);
    const two = createMemoryRepository(CONTRACT_BUDGET);
    await one.upsert<Account>('accounts', { ...acct });
    expect(await two.list<Account>('accounts')).toEqual([]);
  });
});
