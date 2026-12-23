import { budgetSettingId } from '../../src/domain/budgetSettings';
import type { CurrencyCode } from '../../src/domain/currency';
import {
  type Favourite,
  FAVOURITE_PREFIX,
  favouriteValue,
  fillFrom,
  parseFavourites,
} from '../../src/domain/favourites';
import { keypadToMinor } from '../../src/domain/keypad';
import type { Account, BudgetSetting, Category, CategoryGroup, Payee } from '../../src/domain/types';
import { minorToDigits } from '../../src/features/transactions/format';

const meta = { budgetId: 'b1', updatedAt: '2026-12-23T10:00:00.000Z', deleted: false };
const VALUE = { v: 1, name: 'Taxi', mode: 'expense', amount: 3000, accountId: 'cash', payeeId: 'p1', categoryId: 'c1', memo: 'home', sort: 0 };
const raw = (n: string, value: string, over: Partial<BudgetSetting> = {}): BudgetSetting => {
  const key = FAVOURITE_PREFIX + n;
  return { ...meta, id: budgetSettingId('b1', key), key, value, ...over };
};
const row = (n: string, over: Record<string, unknown> = {}) => raw(n, JSON.stringify({ ...VALUE, ...over }));

describe('parseFavourites', () => {
  test('reads a row; its id is the row id', () => {
    const { v: _v, ...fields } = VALUE;
    expect(FAVOURITE_PREFIX).toBe('favourite:');
    expect(parseFavourites([row('a')])).toEqual([{ id: row('a').id, ...fields }]);
    expect(parseFavourites([row('a', { mode: 'income', amount: null, payeeId: null, categoryId: null, memo: null })])).toMatchObject([
      { mode: 'income', amount: null, payeeId: null, categoryId: null, memo: null },
    ]);
  });

  test('favouriteValue is read back unchanged', () => {
    const [f] = parseFavourites([row('a')]);
    expect(JSON.parse(favouriteValue(f))).toEqual(VALUE);
    expect(parseFavourites([raw('a', favouriteValue(f))])).toEqual([f]);
  });

  test('deleted rows and other settings are left out', () => {
    expect(parseFavourites([{ ...row('a'), deleted: true }, { ...row('b'), key: 'bill-dismissed:b' }])).toEqual([]);
  });

  test.each(['', 'nope', 'null', '1', '"x"', '[]', '{}'])('the value %j is skipped', (value) => {
    expect(parseFavourites([raw('bad', value), row('good')])).toHaveLength(1);
  });

  test.each<[string, unknown]>([
    ['v', 2], ['v', '1'], ['v', undefined],
    ['name', 5], ['name', undefined], ['name', '  '],
    ['mode', 'transfer'], ['mode', undefined],
    ['amount', 0], ['amount', -5], ['amount', 1.5], ['amount', 2 ** 53], ['amount', '3000'], ['amount', undefined],
    ['accountId', null], ['accountId', undefined],
    ['payeeId', 1], ['payeeId', undefined],
    ['categoryId', false], ['categoryId', undefined],
    ['memo', 1], ['memo', undefined],
    ['sort', '1'], ['sort', null], ['sort', 2 ** 53], ['sort', -(2 ** 53)], ['sort', undefined],
  ])('%s = %j is skipped', (field, value) => {
    expect(parseFavourites([row('bad', { [field]: value }), row('good')])).toHaveLength(1);
  });

  test('a sort too large to be a number is skipped', () => {
    expect(parseFavourites([raw('a', JSON.stringify(VALUE).replace('"sort":0', '"sort":1e999'))])).toEqual([]);
  });

  test('ordered by sort, then name, then id, whatever the order of the rows', () => {
    const rows = [row('1', { sort: 2, name: 'A' }), row('2', { sort: 1, name: 'C' }), row('3', { sort: 1, name: 'B' }), row('4', { sort: 1, name: 'B' })];
    const got = parseFavourites(rows);
    expect(got.map((f) => f.name)).toEqual(['B', 'B', 'C', 'A']);
    expect(got[0].id < got[1].id).toBe(true);
    expect(parseFavourites([...rows].reverse())).toEqual(got);
  });
});

describe('fillFrom', () => {
  const account = (id: string, currency: CurrencyCode, over: Partial<Account> = {}): Account => ({
    ...meta, id, name: id, type: 'cash', currency, closed: false, sort: 0, icon: null, ...over,
  });
  const category = (id: string, over: Partial<Category> = {}): Category => ({
    ...meta, id, groupId: 'g', name: id, sort: 0, hidden: false, icon: null, color: null, systemKey: null, target: null, ...over,
  });
  const group: CategoryGroup = { ...meta, id: 'g', name: 'Everyday', sort: 0, hidden: false };
  const payee: Payee = { ...meta, id: 'p1', name: 'Driver', defaultCategoryId: null };
  const accounts = [account('cash', 'IQD'), account('usd', 'USD')];
  const ctx = { accounts, categories: [category('c1')], groups: [group], payees: [payee], defaultAccountId: 'cash' };
  const fav = (over: Partial<Favourite> = {}): Favourite => ({
    id: 'f', name: 'Taxi', mode: 'expense', amount: 3000, accountId: 'cash', payeeId: 'p1', categoryId: 'c1', memo: 'home', sort: 0, ...over,
  });

  test('fills every field', () => {
    expect(fillFrom(fav(), ctx)).toEqual({ digits: '3000', accountId: 'cash', payeeName: 'Driver', categoryId: 'c1', memo: 'home' });
  });

  test('nothing remembered: no digits, empty text', () => {
    expect(fillFrom(fav({ amount: null, payeeId: null, categoryId: null, memo: null }), ctx)).toEqual({
      digits: null, accountId: 'cash', payeeName: '', categoryId: null, memo: '',
    });
  });

  test.each<[string, CurrencyCode, number, string]>([
    ['cash', 'IQD', 3000, '3000'],
    ['usd', 'USD', 1250, '12.50'],
    ['usd', 'USD', 1200, '12.00'],
    ['usd', 'USD', 5, '0.05'],
  ])('digits are those of the keypad: %s %s %i', (accountId, currency, amount, digits) => {
    const got = fillFrom(fav({ accountId, amount }), ctx).digits!;
    expect(got).toBe(digits);
    expect(got).toBe(minorToDigits(amount, currency));
    expect(keypadToMinor(got, currency)).toBe(amount);
  });

  test('a deleted or missing payee and category are left empty', () => {
    const gone = { ...ctx, payees: [{ ...payee, deleted: true }], categories: [category('c1', { deleted: true })] };
    for (const c of [gone, { ...ctx, payees: [], categories: [] }])
      expect(fillFrom(fav(), c)).toMatchObject({ payeeName: '', categoryId: null, digits: '3000' });
  });

  test('a hidden category is left empty', () => {
    expect(fillFrom(fav(), { ...ctx, categories: [category('c1', { hidden: true })] }).categoryId).toBeNull();
  });

  test('a category of a hidden, deleted or missing group is left empty', () => {
    for (const groups of [[{ ...group, hidden: true }], [{ ...group, deleted: true }], []])
      expect(fillFrom(fav(), { ...ctx, groups })).toMatchObject({ categoryId: null, digits: '3000' });
  });

  test('Ready to Assign, always stored hidden in a hidden group, is kept for income only; Rate change never', () => {
    const rta = { ...ctx, groups: [{ ...group, hidden: true }], categories: [category('c1', { hidden: true, systemKey: 'rta' })] };
    expect(fillFrom(fav({ mode: 'income' }), rta).categoryId).toBe('c1');
    expect(fillFrom(fav(), rta).categoryId).toBeNull();
    const fx = { ...ctx, categories: [category('c1', { systemKey: 'fx_rate_change' })] };
    expect(fillFrom(fav({ mode: 'income' }), fx).categoryId).toBeNull();
  });

  describe('closed account', () => {
    const closed = { ...ctx, accounts: [...accounts, account('old', 'USD', { closed: true })] };
    const f = fav({ accountId: 'old', amount: 1250 });
    test('the amount is kept when the default account has the same currency', () => {
      expect(fillFrom(f, { ...closed, defaultAccountId: 'usd' })).toMatchObject({ accountId: null, digits: '12.50' });
    });
    test('the amount is left out for another currency, or without a usable default account', () => {
      expect(fillFrom(f, closed)).toMatchObject({ accountId: null, digits: null, payeeName: 'Driver' });
      expect(fillFrom(f, { ...closed, defaultAccountId: null }).digits).toBeNull();
      expect(fillFrom(f, { ...closed, defaultAccountId: 'none' }).digits).toBeNull();
      expect(fillFrom(f, { ...closed, defaultAccountId: 'old' }).digits).toBeNull();
    });
  });

  test('a deleted or missing account: no account and no amount', () => {
    const deleted = { ...ctx, accounts: [...accounts, account('old', 'IQD', { deleted: true })] };
    for (const c of [ctx, deleted])
      expect(fillFrom(fav({ accountId: 'old' }), c)).toMatchObject({ accountId: null, digits: null, memo: 'home' });
  });
});
