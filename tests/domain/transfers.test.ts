import { buildTransfer } from '../../src/domain/transfers';
import { STARTER_CATEGORIES, SYSTEM_CATEGORIES, SYSTEM_GROUP } from '../../src/domain/starterCategories';
import { toIqd } from '../../src/domain/money';
import type { Account } from '../../src/domain/types';
import type { CurrencyCode } from '../../src/domain/currency';

const acct = (id: string, currency: CurrencyCode): Account => ({
  id,
  budgetId: 'b1',
  updatedAt: '',
  deleted: false,
  name: id,
  type: 'cash',
  currency,
  closed: false,
  sort: 0,
  icon: null,
});
const base = { feeCategoryId: 'fees', date: '2026-12-09', time: null, rateMilliFrom: 1000 };

describe('buildTransfer', () => {
  test('same-currency transfer has equal opposite amounts and no category', () => {
    const rows = buildTransfer({ ...base, from: acct('a', 'IQD'), to: acct('b', 'IQD'), amount: 50000, name: 'Top up' });
    expect(rows).toHaveLength(2);
    const [f, t] = rows;
    expect(f).toMatchObject({ accountId: 'a', amount: -50000, amountIqd: -50000, rateMilli: 1000, kind: 'transfer', categoryId: null, name: 'Top up', cleared: 'uncleared', approved: true });
    expect(t).toMatchObject({ accountId: 'b', amount: 50000, amountIqd: 50000, rateMilli: 1000, kind: 'transfer', categoryId: null });
    expect(f.transferPeerId).toBe(t.id);
    expect(t.transferPeerId).toBe(f.id);
    expect(f.transferAccountId).toBe('b');
    expect(t.transferAccountId).toBe('a');
  });

  test('same foreign currency uses rateMilliFrom on both sides', () => {
    const rows = buildTransfer({ ...base, from: acct('a', 'USD'), to: acct('b', 'USD'), amount: 1050, rateMilliFrom: 1_475_000 });
    expect(rows.map((r) => [r.amount, r.amountIqd, r.rateMilli])).toEqual([
      [-1050, -15488, 1_475_000],
      [1050, 15488, 1_475_000],
    ]);
  });

  test('fee creates bank_fees expense', () => {
    const rows = buildTransfer({ ...base, from: acct('card', 'IQD'), to: acct('cash', 'IQD'), amount: 250000, fee: 2000 });
    expect(rows).toHaveLength(3);
    const fee = rows[2];
    expect(fee).toMatchObject({ accountId: 'card', kind: 'normal', amount: -2000, amountIqd: -2000, categoryId: 'fees', name: 'Transfer fee', transferPeerId: null });
    const sum = (id: string) => rows.filter((r) => r.accountId === id).reduce((s, r) => s + r.amount, 0);
    expect(sum('card')).toBe(-252000);
    expect(sum('cash')).toBe(250000);
  });

  test('USD→IQD exchange uses actual rate', () => {
    const rows = buildTransfer({ ...base, from: acct('usd', 'USD'), to: acct('iqd', 'IQD'), amount: 10000, receivedAmount: 148000, rateMilliFrom: 1_310_000 });
    const [f, t] = rows;
    expect(f).toMatchObject({ amount: -10000, amountIqd: -148000, rateMilli: 1_480_000 });
    expect(t).toMatchObject({ amount: 148000, amountIqd: 148000, rateMilli: 1000 });
  });

  test('IQD→USD uses IQD side value', () => {
    const [f, t] = buildTransfer({ ...base, from: acct('iqd', 'IQD'), to: acct('usd', 'USD'), amount: 150000, receivedAmount: 10000 });
    expect(f).toMatchObject({ amount: -150000, amountIqd: -150000, rateMilli: 1000 });
    expect(t).toMatchObject({ amount: 10000, amountIqd: 150000, rateMilli: 1_500_000 });
  });

  test('foreign→foreign values at from rate; to side implied rate reproduces IQD', () => {
    const [f, t] = buildTransfer({ ...base, from: acct('usd', 'USD'), to: acct('eur', 'EUR'), amount: 10000, receivedAmount: 9200, rateMilliFrom: 1_480_000 });
    expect(f).toMatchObject({ amountIqd: -148000, rateMilli: 1_480_000 });
    expect(t.amountIqd).toBe(148000);
    expect(toIqd(t.amount, 'EUR', t.rateMilli)).toBe(148000);
  });

  test('transfer to same account throws', () => {
    expect(() => buildTransfer({ ...base, from: acct('a', 'IQD'), to: acct('a', 'IQD'), amount: 100 })).toThrow(/same account/);
  });

  test('zero or negative rate throws', () => {
    for (const r of [0, -5]) {
      expect(() => buildTransfer({ ...base, from: acct('a', 'USD'), to: acct('b', 'USD'), amount: 100, rateMilliFrom: r })).toThrow(/rate/);
    }
  });

  test('validation: cross-currency needs receivedAmount, fee ≥ 0, date format, integers', () => {
    const iqd = acct('a', 'IQD');
    const usd = acct('b', 'USD');
    expect(() => buildTransfer({ ...base, from: iqd, to: usd, amount: 100 })).toThrow(/receivedAmount/);
    expect(() => buildTransfer({ ...base, from: iqd, to: usd, amount: 100, receivedAmount: 0 })).toThrow(/receivedAmount/);
    expect(() => buildTransfer({ ...base, from: iqd, to: acct('c', 'IQD'), amount: 100, fee: -1 })).toThrow(/fee/);
    expect(() => buildTransfer({ ...base, from: iqd, to: acct('c', 'IQD'), amount: 100, date: '2026-1-9' })).toThrow(/date/);
    expect(() => buildTransfer({ ...base, from: iqd, to: acct('c', 'IQD'), amount: 1.5 })).toThrow(/amount/);
    expect(() => buildTransfer({ ...base, from: iqd, to: acct('c', 'IQD'), amount: 0 })).toThrow(/amount/);
  });
});

describe('buildTransfer categoryId (I owe accounts)', () => {
  const loan: Account = { ...acct('loan', 'IQD'), type: 'liability' };

  test('repayment: the category goes on the on-budget (from) side only', () => {
    const [f, t] = buildTransfer({ ...base, from: acct('cash', 'IQD'), to: loan, amount: 40000, categoryId: 'debt' });
    expect(f).toMatchObject({ accountId: 'cash', categoryId: 'debt', kind: 'transfer' });
    expect(t).toMatchObject({ accountId: 'loan', categoryId: null, kind: 'transfer' });
  });

  test('borrowing: the category goes on the on-budget (to) side only', () => {
    const [f, t] = buildTransfer({ ...base, from: loan, to: acct('cash', 'IQD'), amount: 40000, categoryId: 'rta' });
    expect(f.categoryId).toBeNull();
    expect(t.categoryId).toBe('rta');
  });

  test('null or omitted categoryId leaves both sides uncategorised', () => {
    for (const categoryId of [null, undefined]) {
      const rows = buildTransfer({ ...base, from: acct('cash', 'IQD'), to: loan, amount: 1, categoryId });
      expect(rows.map((r) => r.categoryId)).toEqual([null, null]);
    }
  });

  test('a category is refused unless exactly one side is an I owe account', () => {
    expect(() => buildTransfer({ ...base, from: acct('a', 'IQD'), to: acct('b', 'IQD'), amount: 1, categoryId: 'debt' })).toThrow(/category/i);
    const loan2: Account = { ...acct('loan2', 'IQD'), type: 'liability' };
    expect(() => buildTransfer({ ...base, from: loan, to: loan2, amount: 1, categoryId: 'debt' })).toThrow(/category/i);
  });
});

describe('STARTER_CATEGORIES', () => {
  test('matches the spec list plus System and Fees & charges groups', () => {
    expect(STARTER_CATEGORIES).toEqual([
      { group: 'Bills', categories: ['Rent', 'Generator', 'National electricity', 'Water', 'Internet', 'Mobile top-up', 'Subscriptions'] },
      { group: 'Everyday', categories: ['Groceries', 'Eating out', 'Fuel', 'Taxi & transport', 'Household'] },
      { group: 'Personal', categories: ['Clothing', 'Health & pharmacy', 'Personal care', 'Education'] },
      { group: 'Social', categories: ['Gifts & occasions', 'Family support', 'Charity & zakat'] },
      { group: 'Car', categories: ['Maintenance', 'Registration & insurance'] },
      { group: 'Fun', categories: ['Entertainment', 'Hobbies', 'Travel'] },
      { group: 'Goals', categories: ['Emergency fund'] },
      { group: 'Money owed', categories: [] },
      { group: 'System', categories: ['Inflow: Ready to Assign', 'Rate change'] },
      { group: 'Fees & charges', categories: ['Bank fees'] },
    ]);
    expect(SYSTEM_GROUP).toBe('System');
    expect(SYSTEM_CATEGORIES).toEqual([
      { name: 'Inflow: Ready to Assign', group: 'System', systemKey: 'rta', hidden: true },
      { name: 'Rate change', group: 'System', systemKey: 'fx_rate_change', hidden: true },
      { name: 'Bank fees', group: 'Fees & charges', systemKey: 'bank_fees', hidden: false },
    ]);
  });
});
