// Splitting a payment on the Add screen: the parts, their keypad, Rest, Split evenly, notes and the words.
import React from 'react';
import { DeviceEventEmitter, ScrollView, StyleSheet, View } from 'react-native';
import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react-native';
import AddRoute from '../../app/add';
import type { Repository } from '../../src/data/repository';
import { today } from '../../src/data/serviceUtils';
import type { Services } from '../../src/data/services';
import type { Account, Category, Payee, Subtransaction, Transaction } from '../../src/domain/types';
import { DataProvider, useDataReady, useRepo, useServices } from '../../src/features/data';
import { SessionProvider } from '../../src/features/session';
import { testDeviceDb } from '../support/sessionFakes';

// No live rates in tests: only manual rates count.
jest.mock('../../src/platform/fx', () => ({ fetchLiveRates: jest.fn(async () => ({})) }));

let mockParams: Record<string, string | undefined> = {};
const mockBack = jest.fn();
jest.mock('expo-router', () => ({
  ...jest.requireActual('expo-router'),
  useRouter: () => ({ back: mockBack, replace: jest.fn(), push: jest.fn(), canGoBack: () => true }),
  useLocalSearchParams: () => mockParams,
}));

// The smallest phone the app is made for, with a status bar and a navigation bar.
jest.mock('react-native-safe-area-context', () => ({
  ...require('react-native-safe-area-context/jest/mock').default,
  useSafeAreaInsets: () => ({ top: 24, bottom: 48, left: 0, right: 0 }),
}));
let mockDims = { width: 360, height: 640, scale: 1, fontScale: 1 };
jest.mock('react-native/Libraries/Utilities/useWindowDimensions', () => ({ __esModule: true, default: () => mockDims }));

type Out = { services?: Services; repo?: Repository };
function Probe({ out, children }: { out: Out; children: () => React.ReactNode }) {
  return useDataReady() ? <Inner out={out}>{children}</Inner> : null;
}
function Inner({ out, children }: { out: Out; children: () => React.ReactNode }) {
  out.services = useServices();
  out.repo = useRepo();
  return <>{children()}</>;
}

/** What every test starts with: Cash (the default account) and Bank in IQD, Dollars in USD. */
type World = { s: Services; repo: Repository; cash: Account; bank: Account; usd: Account; cat: (name: string) => string; payee: (name: string) => Promise<string> };

/** The Add screen on a real SQLite repository; `seed` returns the route params. */
async function mount(seed: (w: World) => Promise<Record<string, string> | void> = async () => {}): Promise<World> {
  const out: Out = {};
  let ready = false;
  const tree = () => (
    <SessionProvider client={null} deviceDb={testDeviceDb({ 'budget.id': 'b1' })}>
      <DataProvider>
        <Probe out={out}>{() => (ready ? <AddRoute /> : null)}</Probe>
      </DataProvider>
    </SessionProvider>
  );
  const r = await render(tree());
  await waitFor(() => expect(out.services).toBeDefined());
  const { services: s, repo } = out as Required<Out>;
  let world!: World;
  await act(async () => {
    await s.seedBudget('Home', ['Groceries', 'Fuel', 'Rent']);
    await s.setManualRate('USD', 1_500_000);
    const account = (name: string, currency: 'IQD' | 'USD') => s.createAccount({ name, type: 'cash', currency, startingBalance: 0 });
    const cash = await account('Cash', 'IQD');
    const bank = await account('Bank', 'IQD');
    const usd = await account('Dollars', 'USD');
    const categories = await repo.list<Category>('categories');
    world = {
      s,
      repo,
      cash,
      bank,
      usd,
      cat: (name) => categories.find((c) => c.name === name || c.systemKey === name)!.id,
      payee: async (name) => (await repo.upsert<Payee>('payees', { name, defaultCategoryId: null })).id,
    };
    mockParams = (await seed(world)) ?? {};
    await repo.list('rates');
  });
  ready = true;
  await r.rerender(tree());
  await screen.findByTestId('quick-add');
  await screen.findByTestId('amount');
  return world;
}

const payments = async (repo: Repository) =>
  (await repo.list<Transaction>('transactions')).filter((t) => t.kind !== 'adjustment' && t.kind !== 'revaluation');
const partsOf = async (repo: Repository, transactionId?: string) =>
  (await repo.list<Subtransaction>('subtransactions', transactionId ? { transactionId } : {})).sort((a, b) => (a.id < b.id ? -1 : 1));
/** [category, amount, note] of every stored part. */
const saved = async (w: World) => {
  const names = new Map((await w.repo.list<Category>('categories')).map((c) => [c.id, c.name]));
  return (await partsOf(w.repo)).map((p) => [names.get(p.categoryId), p.amount, p.name]);
};

const button = (name: string | RegExp) => screen.getByRole('button', { name });
const press = (name: string | RegExp) => fireEvent.press(button(name));
const typeOn = async (pad: string, keys: string[]) => {
  for (const k of keys)
    await fireEvent.press(k === 'back' ? within(screen.getByTestId(pad)).getByLabelText('Delete digit') : within(screen.getByTestId(pad)).getByText(k));
};
const type = (...keys: string[]) => typeOn('keypad', keys);
const typePart = (...keys: string[]) => typeOn('split-keypad', keys);
const state = () => screen.getByTestId('split-state');
/** What each part is announced as. */
const parts = () =>
  screen
    .getAllByRole('button')
    .map((b) => b.props.accessibilityLabel as string)
    .filter((n) => /^Part \d+, /.test(n));
const chosen = () =>
  screen.getAllByRole('button').filter((b) => /^Part \d+, /.test(b.props.accessibilityLabel) && b.props.accessibilityState?.selected).map((b) => b.props.accessibilityLabel);
const pick = async (part: number, name: string) => {
  await press(new RegExp(`^Part ${part} category`));
  await fireEvent.changeText(screen.getByLabelText('Search categories'), name);
  await press(name);
};
const note = async (text: string) => {
  await press(/^Note for part/);
  await fireEvent.changeText(screen.getByLabelText(/^Note for part/), text);
  await press('Done');
};
const closed = () => waitFor(() => expect(mockBack).toHaveBeenCalled());
const account = async (from: string, to: string) => {
  await press(`From, ${from}`);
  await fireEvent.press(within(await screen.findByTestId('account-picker')).getByText(to));
};

beforeEach(() => {
  jest.clearAllMocks();
  mockDims = { ...mockDims, width: 360, height: 640, fontScale: 1 };
});

describe('a new split', () => {
  test('a market bill in a few taps: category, amount, category, Rest', async () => {
    const w = await mount();
    await type('4', '7', '2', '5', '0');
    await press('Split');
    expect(parts()).toEqual(['Part 1, no category, no amount', 'Part 2, no category, no amount']);
    expect(state()).toHaveTextContent('47,250 left to split');
    await pick(1, 'Groceries');
    expect(chosen()).toEqual(['Part 1, Groceries, no amount']);
    await typePart('3', '5', '000');
    expect(state()).toHaveTextContent('12,250 left to split');
    await pick(2, 'Rent');
    expect(chosen()).toEqual(['Part 2, Rent, no amount']);
    await press('Rest · 12,250');
    expect(parts()).toEqual(['Part 1, Groceries, 35,000', 'Part 2, Rent, 12,250']);
    expect(state()).toHaveTextContent('All split');
    expect(screen.queryByRole('button', { name: /^Rest/ })).toBeNull();
    await press('Done');
    expect(button('Category, Split (2)')).toBeTruthy();
    await press('Save expense');
    await closed();
    expect(await saved(w)).toEqual([
      ['Groceries', -35_000, null],
      ['Rent', -12_250, null],
    ]);
  });

  test('no system keyboard for an amount', async () => {
    await mount();
    await press('Split');
    expect(within(screen.getByTestId('split-editor')).queryAllByLabelText(/amount/).filter((n) => n.type === 'TextInput')).toEqual([]);
  });

  test('Rest adds to a part that has an amount, and is there only when something is missing', async () => {
    await mount();
    await type('9', '000');
    await press('Split');
    await typePart('5', '000');
    await press('Rest · 4,000');
    expect(parts()[0]).toBe('Part 1, no category, 9,000');
    await press(/^Part 2, /);
    expect(screen.queryByRole('button', { name: /^Rest/ })).toBeNull();
    await typePart('1', '000');
    expect(state()).toHaveTextContent('1,000 too much');
    expect(screen.queryByRole('button', { name: /^Rest/ })).toBeNull();
  });

  test('Split evenly over three parts, the odd note first', async () => {
    await mount();
    await type('1', '0', '000');
    await press('Split');
    await press('Add part');
    expect(chosen()).toEqual(['Part 3, no category, no amount']);
    await press('Split evenly');
    expect(parts().map((p) => p.replace(/^.*category, /, ''))).toEqual(['3,500', '3,250', '3,250']);
    expect(state()).toHaveTextContent('Choose a category for each part');
  });

  test('dollars have cents, with a point on the keypad; the dinars add up as well', async () => {
    const w = await mount(async (w) => ({ accountId: w.usd.id }));
    await type('1', '0');
    await press('Split');
    await press('Add part');
    for (const [i, name] of ['Groceries', 'Fuel', 'Rent'].entries()) await pick(i + 1, name);
    await press('Split evenly');
    expect(parts()).toEqual(['Part 1, Groceries, 3.34', 'Part 2, Fuel, 3.33', 'Part 3, Rent, 3.33']);
    await press(/^Part 3, /);
    await typePart('back', 'back', 'back', '.', '0', '5');
    expect(state()).toHaveTextContent('$0.28 left to split');
    await press('Rest · $0.28');
    await press('Done');
    await press('Save expense');
    await closed();
    const [t] = await payments(w.repo);
    const rows = await partsOf(w.repo, t.id);
    expect(rows.map((p) => p.amount)).toEqual([-334, -333, -333]);
    expect(rows.reduce((sum, p) => sum + p.amountIqd, 0)).toBe(t.amountIqd);
  });

  test('the row says what is missing and opens the split again', async () => {
    await mount();
    await press('Split');
    expect(state()).toHaveTextContent('Enter the total first');
    await press('Done');
    expect(button('Category, Split (2), Enter the total first')).toBeTruthy();
    await type('5', '000');
    await press('Category, Split (2), 5,000 left to split');
    await typePart('5', '000');
    await press('Done');
    await press('Category, Split (2), Enter an amount for each part');
    // The first part without an amount is the one to type.
    expect(chosen()).toEqual(['Part 2, no category, no amount']);
    await press('Split evenly');
    await press('Done');
    expect(button('Category, Split (2), Choose a category for each part')).toBeTruthy();
    expect(screen.getByText('Choose a category for each part')).toBeTruthy();
    expect(button('Save expense')).toBeDisabled();
  });

  test('a new total leaves the parts alone', async () => {
    await mount();
    await type('9', '000');
    await press('Split');
    await press('Split evenly');
    await press('Done');
    await type('back');
    await press('Category, Split (2), 8,100 too much');
    expect(parts().map((p) => p.replace(/^.*category, /, ''))).toEqual(['4,500', '4,500']);
  });

  test('parts can be taken away down to two, and the choice stays on the same part', async () => {
    await mount();
    await type('9');
    await press('Split');
    expect(screen.queryByRole('button', { name: /^Remove part/ })).toBeNull();
    await press('Add part');
    await press('Add part');
    await typePart('4');
    await press('Remove part 1');
    expect(chosen()).toEqual(['Part 3, no category, 4']);
    await press('Remove part 3');
    expect(chosen()).toEqual(['Part 2, no category, no amount']);
    expect(screen.queryByRole('button', { name: /^Remove part/ })).toBeNull();
  });

  test('two parts may have the same category, each with its note', async () => {
    const w = await mount();
    await type('4', '000');
    await press('Split');
    await pick(1, 'Groceries');
    await note('  Milk ');
    expect(screen.getByText(/Milk/)).toBeTruthy();
    await pick(2, 'Groceries');
    await press('Split evenly');
    await press('Done');
    await press('Save expense');
    await closed();
    expect(await saved(w)).toEqual([
      ['Groceries', -2_000, 'Milk'],
      ['Groceries', -2_000, null],
    ]);
  });

  test("the phone's Back in the category list or a note goes back to the parts, not out of the split", async () => {
    await mount();
    await press('Split');
    for (const open of [/^Part 2 category/, /^Note for part/]) {
      await press(open);
      expect(screen.queryByTestId('split-state')).toBeNull();
      await fireEvent.press(screen.getByLabelText('Close sheet'));
      expect(state()).toBeTruthy();
    }
    await fireEvent.press(screen.getByLabelText('Close sheet'));
    expect(screen.queryByTestId('split-editor')).toBeNull();
  });
});

describe('another account', () => {
  test('the parts keep their digits, as the total does, and nothing is lost on the way back', async () => {
    await mount(async (w) => ({ accountId: w.usd.id }));
    await type('1', '3', '.', '2', '5');
    await press('Split');
    await pick(1, 'Fuel');
    await typePart('7', '.', '5');
    await pick(2, 'Rent');
    await press('Rest · $5.75');
    await press('Done');
    expect(button('Save expense')).toBeEnabled();
    await account('Dollars', 'Cash');
    expect(screen.getByTestId('amount')).toHaveTextContent('13');
    expect(button('Save expense')).toBeDisabled();
    await press('Category, Split (2), 1 left to split');
    expect(parts()).toEqual(['Part 1, Fuel, 7', 'Part 2, Rent, 5']);
    await press('Done');
    await account('Cash', 'Dollars');
    expect(button('Category, Split (2)')).toBeTruthy();
    expect(button('Save expense')).toBeEnabled();
  });
});

describe('an existing split', () => {
  /** $13.25, one part with a note. */
  const edit = (change?: (w: World, id: string) => Promise<unknown>) =>
    mount(async (w) => {
      const t = await w.s.addTransaction({
        accountId: w.usd.id,
        date: today(),
        amount: -1_325,
        rateMilli: 1_500_000,
        splits: [
          { categoryId: w.cat('Groceries'), amount: -750, name: ' Milk ' },
          { categoryId: w.cat('Fuel'), amount: -575 },
        ],
      });
      await change?.(w, t.id);
      return { id: t.id };
    });
  /** A stored part as another device may have left it. */
  const alter = async (w: World, id: string, i: number, patch: Partial<Subtransaction>) => {
    const { budgetId: _b, updatedAt: _u, deleted: _d, ...row } = (await partsOf(w.repo, id))[i];
    await w.repo.upsert<Subtransaction>('subtransactions', { ...row, ...patch });
  };

  test('looked at, renamed and saved: no part is written', async () => {
    const w = await edit();
    const before = await partsOf(w.repo);
    await press('Category, Split (2)');
    expect(parts()).toEqual(['Part 1, Groceries, 7.50,  Milk ', 'Part 2, Fuel, 5.75']);
    await press('Done');
    await fireEvent.changeText(screen.getByLabelText('Name / note'), 'Shop');
    await press('Save changes');
    await closed();
    expect(await partsOf(w.repo)).toEqual(before);
    expect((await payments(w.repo))[0].name).toBe('Shop');
  });

  test('a new amount keeps the notes, the rows and what adds up', async () => {
    const w = await edit();
    const before = await partsOf(w.repo);
    await type('back', 'back', 'back', '.', '9', '9');
    await press('Category, Split (2), $0.74 left to split');
    await press(/^Part 2, /);
    await press('Rest · $0.74');
    await press('Done');
    await press('Save changes');
    await closed();
    const [t] = await payments(w.repo);
    const after = await partsOf(w.repo);
    expect(after[0]).toEqual(before[0]);
    expect(after[1]).toMatchObject({ id: before[1].id, amount: -649 });
    expect(after.reduce((sum, p) => sum + p.amountIqd, 0)).toBe(t.amountIqd);
  });

  test('a new rate keeps the notes and adds up in dinars', async () => {
    const w = await edit();
    await press(/^Rate, /);
    await fireEvent.changeText(screen.getByLabelText('Rate'), '1333.333');
    await press('Save changes');
    await closed();
    const [t] = await payments(w.repo);
    expect(t).toMatchObject({ rateMilli: 1_333_333, amount: -1_325 });
    expect(await saved(w)).toEqual([
      ['Groceries', -750, ' Milk '],
      ['Fuel', -575, null],
    ]);
    expect((await partsOf(w.repo)).reduce((sum, p) => sum + p.amountIqd, 0)).toBe(t.amountIqd);
  });

  test('only a note changes: it is saved', async () => {
    const w = await edit();
    await press('Category, Split (2)');
    await press(/^Part 2, /);
    await note('Diesel');
    await press('Done');
    await press('Save changes');
    await closed();
    expect((await saved(w)).map((p) => p[2])).toEqual([' Milk ', 'Diesel']);
  });

  test('a deleted category: the date can still change, the money only with a new one', async () => {
    const w = await edit((w) => w.repo.softDelete('categories', w.cat('Fuel')));
    expect(button('Category, Split (2), Choose a category for each part')).toBeTruthy();
    expect(button('Save changes')).toBeEnabled();
    await type('back');
    expect(button('Save changes')).toBeDisabled();
    await type('5');
    await press(/^Category, Split/);
    expect(parts()[1]).toBe('Part 2, no category, 5.75');
    await pick(2, 'Rent');
    await press('Done');
    await press('Save changes');
    await closed();
    expect(await saved(w)).toEqual([
      ['Groceries', -750, ' Milk '],
      ['Rent', -575, null],
    ]);
  });

  test('parts that do not add up are left alone until they are put right', async () => {
    const w = await edit((w, id) => alter(w, id, 1, { amount: -500, amountIqd: -7_500 }));
    const before = await partsOf(w.repo);
    await fireEvent.changeText(screen.getByLabelText('Name / note'), 'Shop');
    await press('Save changes');
    await closed();
    expect(await partsOf(w.repo)).toEqual(before);
  });

  test('parts that do not add up can be put right', async () => {
    const w = await edit((w, id) => alter(w, id, 1, { amount: -500, amountIqd: -7_500 }));
    await press('Category, Split (2), $0.75 left to split');
    await press(/^Part 2, /);
    await press('Rest · $0.75');
    await press('Done');
    await press('Save changes');
    await closed();
    expect((await partsOf(w.repo)).map((p) => [p.amount, p.amountIqd])).toEqual([
      [-750, -11_250],
      [-575, -8_625],
    ]);
  });

  test('a part that goes the other way shows its minus; the first key starts it anew', async () => {
    await edit((w, id) => alter(w, id, 1, { amount: 575, amountIqd: 8_625 }));
    await press('Category, Split (2), $11.50 left to split');
    await press('Part 2, Fuel, −5.75');
    await typePart('5');
    expect(parts()[1]).toBe('Part 2, Fuel, 5.00');
  });

  test('a split without its parts opens with two empty ones', async () => {
    await edit(async (w, id) => {
      for (const p of await partsOf(w.repo, id)) await w.repo.softDelete('subtransactions', p.id);
    });
    await press('Category, Split (2), $13.25 left to split');
    expect(parts()).toHaveLength(2);
    expect(screen.queryByRole('button', { name: "Don't split" })).toBeNull();
  });

  describe('a save on the web that was cut off half-way', () => {
    /** The next try writes only this much of it: there is no transaction to roll it back. */
    const cutAfter = (w: World, write: (id: string, input: Parameters<Services['replaceSplits']>[1]) => Promise<unknown>) => {
      w.repo.isPiecemeal = true;
      jest.spyOn(w.s, 'replaceSplits').mockImplementationOnce(async (id, input) => {
        await write(id, input);
        throw new Error('Network request failed');
      });
    };
    const failed = () => screen.findByText('Network request failed');

    test('after the payment: trying the new rate again gives the parts their dinars too', async () => {
      const w = await edit();
      cutAfter(w, async (id, input) => {
        const { budgetId: _b, updatedAt: _u, deleted: _d, ...t } = (await w.repo.get<Transaction>('transactions', id))!;
        await w.repo.upsert<Transaction>('transactions', { ...t, rateMilli: input.rateMilli!, amountIqd: -18_550 });
      });
      await press(/^Rate, /);
      await fireEvent.changeText(screen.getByLabelText('Rate'), '1400');
      await press('Save changes');
      await failed();
      await press('Save changes');
      await closed();
      expect((await payments(w.repo))[0]).toMatchObject({ rateMilli: 1_400_000, amountIqd: -18_550 });
      expect((await partsOf(w.repo)).map((p) => [p.amount, p.amountIqd])).toEqual([
        [-750, -10_500],
        [-575, -8_050],
      ]);
    });

    test('after the payment, with the reply lost: putting the rate back is written as well', async () => {
      const w = await edit();
      const list = w.repo.list.bind(w.repo);
      let isStale = false;
      cutAfter(w, async (id, input) => {
        const old = await list<Transaction>('transactions');
        // The screen doesn't hear of the write.
        isStale = true;
        jest
          .spyOn(w.repo, 'list')
          .mockImplementation(((table: never, where: never) => (isStale && table === 'transactions' && !where ? Promise.resolve(old) : list(table, where))) as never);
        const { budgetId: _b, updatedAt: _u, deleted: _d, ...t } = (await w.repo.get<Transaction>('transactions', id))!;
        await w.repo.upsert<Transaction>('transactions', { ...t, rateMilli: input.rateMilli!, amountIqd: -18_550 });
      });
      await press(/^Rate, /);
      await fireEvent.changeText(screen.getByLabelText('Rate'), '1400');
      await press('Save changes');
      await failed();
      await fireEvent.changeText(screen.getByLabelText('Rate'), '1500');
      await press('Save changes');
      await closed();
      isStale = false;
      expect((await payments(w.repo))[0]).toMatchObject({ rateMilli: 1_500_000, amountIqd: -19_875 });
      expect((await partsOf(w.repo)).map((p) => p.amountIqd)).toEqual([-11_250, -8_625]);
    });

    test('after the first part: putting the amounts back is written as well', async () => {
      const w = await edit();
      cutAfter(w, (id, input) => alter(w, id, 0, { amount: input.splits[0].amount, amountIqd: input.splits[0].amount * 15 }));
      await press('Category, Split (2)');
      await press(/^Part 1, /);
      await typePart('back', 'back', 'back', 'back', '8', '.', '2', '5');
      await press(/^Part 2, /);
      await typePart('back', 'back', 'back', 'back', '5');
      await press('Done');
      await press('Save changes');
      await failed();
      await press('Category, Split (2)');
      await press(/^Part 1, /);
      await typePart('back', 'back', 'back', 'back', '7', '.', '5');
      await press(/^Part 2, /);
      await typePart('back', 'back', 'back', 'back', '5', '.', '7', '5');
      await press('Done');
      await press('Save changes');
      await closed();
      expect((await partsOf(w.repo)).map((p) => [p.amount, p.amountIqd])).toEqual([
        [-750, -11_250],
        [-575, -8_625],
      ]);
    });
  });

  describe('a whole payment on the web, with the reply of its save lost', () => {
    /** The write lands, the form is told that it failed, and the screen doesn't hear of it. */
    const loseReply = (w: World, method: 'replaceSplits' | 'updateTransaction' | 'addTransaction') => {
      w.repo.isPiecemeal = true;
      const real = w.s[method].bind(w.s) as (...a: unknown[]) => Promise<unknown>;
      const list = w.repo.list.bind(w.repo);
      jest.spyOn(w.s, method as never).mockImplementationOnce((async (...a: unknown[]) => {
        const old = await list<Transaction>('transactions');
        const spy = jest
          .spyOn(w.repo, 'list')
          .mockImplementation(((table: never, where: never) => (table === 'transactions' && !where ? Promise.resolve(old) : list(table, where))) as never);
        hear = () => spy.mockRestore();
        await real(...a);
        throw new Error('Network request failed');
      }) as never);
    };
    let hear = () => {};
    const failed = () => screen.findByText('Network request failed');
    const whole = (more: object = {}) =>
      mount(async (w) => ({ id: (await w.s.addTransaction({ accountId: w.usd.id, date: today(), amount: -1000, categoryId: w.cat('Fuel'), ...more })).id }));

    test("splitting it, then Don't split: it is one payment again, with its category", async () => {
      const w = await whole();
      loseReply(w, 'replaceSplits');
      await press('Split');
      await press(/^Part 1, /);
      await typePart('4');
      await pick(2, 'Rent');
      await press(/^Part 2, /);
      await press('Rest · $6.00');
      await press('Done');
      await press('Save changes');
      await failed();
      await press(/^Category, Split/);
      await press("Don't split");
      await press('Save changes');
      await closed();
      hear();
      expect(await payments(w.repo)).toMatchObject([{ kind: 'normal', categoryId: w.cat('Fuel'), amount: -1000 }]);
      expect(await partsOf(w.repo)).toEqual([]);
    });

    test('a new rate, then the old one: the old one is written', async () => {
      const w = await whole();
      loseReply(w, 'updateTransaction');
      await press(/^Rate, /);
      await fireEvent.changeText(screen.getByLabelText('Rate'), '1400');
      await press('Save changes');
      await failed();
      await fireEvent.changeText(screen.getByLabelText('Rate'), '1500');
      await press('Save changes');
      await closed();
      hear();
      expect(await payments(w.repo)).toMatchObject([{ rateMilli: 1_500_000, amountIqd: -15_000 }]);
    });

    test('a new payment: saving it again gives no second one', async () => {
      const w = await mount();
      loseReply(w, 'addTransaction');
      await type('5', '000');
      await press('Save expense');
      await failed();
      await press('Save expense');
      await closed();
      hear();
      expect(await payments(w.repo)).toHaveLength(1);
    });
  });

  test('on the phone, new parts that were written before the approval failed can be put back, also after another failure', async () => {
    const w = await edit((w, id) => w.s.updateTransaction(id, { approved: false }));
    const down = () => Promise.reject(new Error('disk full'));
    const category = async (name: string) => {
      await press(/^Category, Split/);
      await pick(1, name);
      await press('Done');
    };
    jest.spyOn(w.s, 'approveTransaction').mockImplementationOnce(down);
    await category('Rent');
    await press('Save changes');
    await screen.findByText('disk full');
    const replace = jest.spyOn(w.s, 'replaceSplits').mockImplementationOnce(down);
    await press('Save changes');
    await screen.findByText('disk full');
    expect(replace).toHaveBeenCalledTimes(1);
    await category('Groceries');
    await press('Save changes');
    await closed();
    expect((await partsOf(w.repo)).map((p) => p.categoryId).sort()).toEqual([w.cat('Groceries'), w.cat('Fuel')].sort());
  });

  test('parts that add up in dollars but not in dinars get their dinars back when the payment is saved', async () => {
    const w = await edit((w, id) => alter(w, id, 1, { amountIqd: -8_000 }));
    expect(button('Category, Split (2)')).toBeTruthy();
    await press('Save changes');
    await closed();
    expect(await partsOf(w.repo)).toMatchObject([
      { amount: -750, amountIqd: -11_250, name: ' Milk ' },
      { amount: -575, amountIqd: -8_625 },
    ]);
  });

  test('with a deleted category such a split can still get a new name; its parts wait for a category', async () => {
    const w = await edit(async (w, id) => {
      await alter(w, id, 1, { amountIqd: -8_000 });
      await w.repo.softDelete('categories', w.cat('Fuel'));
    });
    const before = await partsOf(w.repo);
    await fireEvent.changeText(screen.getByLabelText('Name / note'), 'Shop');
    await press('Save changes');
    await closed();
    expect((await payments(w.repo))[0].name).toBe('Shop');
    expect(await partsOf(w.repo)).toEqual(before);
  });

  test.each([
    ['the last part', [-66, -66, -65]],
    ['the first part, by another device', [-65, -66, -66]],
  ])('the usual rounding on %s is no damage: nothing is written', async (_, dinars) => {
    let id = '';
    const w = await mount(async (w) => {
      // $0.05 is 65.5 dinars, three of them 196.5.
      const splits = ['Groceries', 'Fuel', 'Rent'].map((name) => ({ categoryId: w.cat(name), amount: -5 }));
      id = (await w.s.addTransaction({ accountId: w.usd.id, date: today(), amount: -15, rateMilli: 1_310_000, splits })).id;
      for (const [i, amountIqd] of dinars.entries()) await alter(w, id, i, { amountIqd });
      return { id };
    });
    const before = await partsOf(w.repo);
    const replace = jest.spyOn(w.s, 'replaceSplits');
    await press('Save changes');
    await closed();
    expect(replace).not.toHaveBeenCalled();
    expect(await partsOf(w.repo)).toEqual(before);
  });

  test('parts that another device changes meanwhile stay when only the name is saved here', async () => {
    const w = await edit();
    await act(async () => {
      const { id } = (await payments(w.repo))[0];
      await alter(w, id, 0, { amount: -825, amountIqd: -12_375, name: 'Bread' });
      await alter(w, id, 1, { amount: -500, amountIqd: -7_500 });
    });
    const theirs = await partsOf(w.repo);
    await fireEvent.changeText(screen.getByLabelText('Name / note'), 'Shop');
    await press('Save changes');
    await closed();
    expect((await payments(w.repo))[0].name).toBe('Shop');
    expect(await partsOf(w.repo)).toEqual(theirs);
  });
});

describe('the room on a small phone', () => {
  const style = (node: any) => StyleSheet.flatten(node.props.style) as any;
  const laidOut = (node: any, height: number) => fireEvent(node, 'layout', { nativeEvent: { layout: { x: 0, y: 0, width: 328, height } } });
  const list = () => screen.getByTestId('split-parts');

  test('the keys get lower and the list takes what is left', async () => {
    await mount();
    await press('Split');
    const key = () => style(within(screen.getByTestId('split-keypad')).getByLabelText('Delete digit')).height;
    expect(key()).toBe(46);
    await laidOut(screen.getByTestId('split-head'), 52);
    await laidOut(screen.getByTestId('split-foot'), 300);
    // 640 less the status bar, the handle, the sheet's padding and the navigation bar.
    expect(style(list()).maxHeight).toBe(510 - 352);
    // Three rows of 44 and the gaps between them.
    expect(style(list()).maxHeight).toBeGreaterThanOrEqual(3 * 44 + 2 * 6);
    await press('Done');
    mockDims = { ...mockDims, height: 844 };
    await press(/^Category, Split/);
    expect(key()).toBe(56);
  });

  test('typing and Rest bring the chosen part back into view', async () => {
    await mount();
    await type('9', '000');
    await press('Split');
    for (let i = 0; i < 4; i++) await press('Add part');
    await press(/^Part 1, /);
    await laidOut(list(), 144);
    const rows = (list() as any).children[0].children as any[];
    for (const [i, row] of rows.entries())
      await fireEvent(row, 'layout', { nativeEvent: { layout: { x: 0, y: i * 50, width: 328, height: 44 } } });
    const scrollTo = jest.spyOn(ScrollView.prototype as any, 'scrollTo');
    const away = () => fireEvent(list(), 'scroll', { nativeEvent: { contentOffset: { x: 0, y: 150 } } });
    await away();
    expect(scrollTo).not.toHaveBeenCalled();
    await typePart('5');
    expect(scrollTo).toHaveBeenLastCalledWith({ y: 0, animated: false });
    scrollTo.mockClear();
    await away();
    await press(/^Rest/);
    expect(scrollTo).toHaveBeenLastCalledWith({ y: 0, animated: false });
    scrollTo.mockRestore();
  });

  test("with large text Don't split leaves the first line to Done", async () => {
    mockDims = { ...mockDims, fontScale: 1.6 };
    await mount();
    await press('Split');
    expect(within(screen.getByTestId('split-head')).queryByText("Don't split")).toBeNull();
    await press("Don't split");
    expect(button('Category, None')).toBeTruthy();
  });

  test('with large text Rest leaves its amount to the words beside it, but is still announced with it', async () => {
    mockDims = { ...mockDims, fontScale: 1.6 };
    await mount();
    await type('5', '000');
    await press('Split');
    expect(within(button('Rest · 5,000')).getByText('Rest')).toBeTruthy();
  });

  test('closing an unfinished split scrolls to the row that says why Save is off; typing the total does not', async () => {
    await mount();
    await press('Split');
    const reveal = jest.spyOn(ScrollView.prototype as any, 'getInnerViewRef').mockReturnValue(null);
    await press('Done');
    expect(reveal).toHaveBeenCalled();
    reveal.mockClear();
    await type('5');
    expect(button('Category, Split (2), 5 left to split')).toBeTruthy();
    expect(reveal).not.toHaveBeenCalled();
  });

  test('with text so large that the row does not fit, its end is shown: the reason', async () => {
    const box = React.createRef<any>();
    const probe = await render(<View ref={box} />);
    const { measureLayout } = box.current;
    await probe.unmount();
    await mount();
    await press('Split');
    const scroller = ScrollView.prototype as any;
    const mocks = [
      jest.spyOn(scroller, 'getInnerViewRef').mockReturnValue({}),
      jest.spyOn(scroller, 'getNativeScrollRef').mockReturnValue({ measure: (done: any) => done(0, 0, 360, 75) }),
      measureLayout.mockImplementation((_to: unknown, done: any) => done(0, 200, 300, 90)),
    ];
    const scrollTo = jest.spyOn(scroller, 'scrollTo');
    await press('Done');
    expect(scrollTo).toHaveBeenLastCalledWith({ y: 200 + 90 - 75, animated: true });
    mocks.forEach((m) => m.mockReset());
    scrollTo.mockRestore();
  });

  test('the keyboard of a note is gone with it, although the phone reports that later', async () => {
    await mount();
    await press('Split');
    await press(/^Note for part/);
    await act(async () => {
      DeviceEventEmitter.emit('keyboardDidShow', { endCoordinates: { height: 252, screenX: 0, screenY: 388, width: 360 } });
    });
    expect(style(screen.getByTestId('sheet-root')).paddingBottom).toBeGreaterThan(0);
    await press('Done');
    expect(style(screen.getByTestId('sheet-root')).paddingBottom).toBeUndefined();
    await act(async () => {
      DeviceEventEmitter.emit('keyboardDidHide', { endCoordinates: { height: 0, screenX: 0, screenY: 640, width: 360 } });
    });
  });
});
