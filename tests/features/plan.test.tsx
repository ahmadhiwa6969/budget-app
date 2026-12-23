import React from 'react';
import { StyleSheet } from 'react-native';
import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react-native';
import type { Repository } from '../../src/data/repository';
import { today } from '../../src/data/serviceUtils';
import type { Services } from '../../src/data/services';
import { getSetting } from '../../src/data/sqliteRepository';
import { shiftDays } from '../../src/domain/schedule';
import type { Account, Assignment, Category, CategoryGroup, ScheduledTransaction, Transaction } from '../../src/domain/types';
import { DataProvider, useDataReady, useRepo, useServices } from '../../src/features/data';
import { SessionProvider } from '../../src/features/session';
import { PlanScreen } from '../../src/features/plan/PlanScreen';
import { testDeviceDb } from '../support/sessionFakes';

const mockPush = jest.fn();
jest.mock('expo-router', () => ({
  ...jest.requireActual('expo-router'),
  useFocusEffect: (cb: () => void) => jest.requireActual('react').useEffect(() => cb(), [cb]),
  useRouter: () => ({ push: mockPush }),
}));

// Glyph the Feather icon renders as text under jest.
const render_glyph = (name: string) =>
  String.fromCodePoint(require('@expo/vector-icons/build/vendor/react-native-vector-icons/glyphmaps/Feather.json')[name]);

const MONTH = today().slice(0, 7);

type Out = { services?: Services; repo?: Repository; setShow?: (v: boolean) => void };
/** Like the tabs layout: render the screen only once the data is ready. */
function Probe({ out }: { out: Out }) {
  return useDataReady() ? <Inner out={out} /> : null;
}
function Inner({ out }: { out: Out }) {
  out.services = useServices();
  out.repo = useRepo();
  const [show, setShow] = React.useState(true);
  out.setShow = setShow;
  return show ? <PlanScreen /> : null;
}

/**
 * Real SQLite repo and services. Seeds: account 850,000; Groceries target 200,000/month with
 * 200,000 assigned and 17,500 spent (available 182,500, funded); Rent target 500,000 with
 * 300,000 assigned (needs 200,000); Fuel spent 10,000 with nothing assigned (overspent).
 * Ready to Assign = 850,000 - 500,000 = 350,000.
 */
async function mount(seed = true) {
  const out: Out = {};
  const deviceDb = testDeviceDb({ 'budget.id': 'b1' });
  await render(
    <SessionProvider client={null} deviceDb={deviceDb}>
      <DataProvider>
        <Probe out={out} />
      </DataProvider>
    </SessionProvider>,
  );
  await waitFor(() => expect(out.services).toBeDefined());
  const { services, repo } = out as Required<Out>;
  const ids: Record<string, string> = {};
  if (seed) {
    await act(async () => {
      await services.seedBudget('Home', ['Groceries', 'Fuel', 'Rent']);
      const cats = await repo.list<Category>('categories');
      for (const c of cats) ids[c.name] = c.id;
      const cash = await services.createAccount({ name: 'Cash', type: 'cash', currency: 'IQD', startingBalance: 850_000 });
      await services.updateCategory(ids.Groceries, { target: { type: 'monthly', amount: 200_000 } });
      await services.updateCategory(ids.Rent, { target: { type: 'monthly', amount: 500_000 } });
      await services.assign(ids.Groceries, MONTH, 200_000);
      await services.assign(ids.Rent, MONTH, 300_000);
      const date = today();
      await services.addTransaction({ accountId: cash.id, date, amount: -17_500, categoryId: ids.Groceries });
      await services.addTransaction({ accountId: cash.id, date, amount: -10_000, categoryId: ids.Fuel });
    });
  }
  return { services, repo, ids, setShow: out.setShow!, deviceDb };
}

const assigned = async (repo: Repository, id: string) =>
  (await repo.list<Assignment>('assignments', { categoryId: id, month: MONTH }))[0]?.amountIqd ?? 0;

describe('plan screen', () => {
  beforeEach(() => mockPush.mockClear());

  test('renders RTA 350,000 and Groceries pill 182,500 funded', async () => {
    await mount();
    expect(await screen.findByText('IQD 350,000')).toBeTruthy();
    const row = screen.getByRole('button', { name: 'Groceries, available 182,500' });
    expect(within(row).getByText('182,500')).toBeTruthy();
    expect(within(row).getByText('200,000 monthly')).toBeTruthy();
    // funded pill colours
    expect(StyleSheet.flatten(within(row).getByText('182,500').parent!.props.style).backgroundColor).toBe('#DDF3E6');
    expect(screen.getByRole('button', { name: 'Rent, available 300,000' })).toBeTruthy();
  });

  test('banner shows Needed this month 200,000', async () => {
    await mount();
    expect(await screen.findByText('Needed this month: 200,000')).toBeTruthy();
  });

  test('overspent filter shows only negative rows', async () => {
    await mount();
    await screen.findByText('IQD 350,000');
    expect(screen.getByRole('button', { name: 'Underfunded 1' })).toBeTruthy();
    await fireEvent.press(screen.getByRole('button', { name: 'Overspent 1' }));
    expect(screen.getByRole('button', { name: 'Fuel, available −10,000' })).toBeTruthy();
    expect(screen.queryByRole('button', { name: /^Groceries/ })).toBeNull();
    expect(screen.queryByRole('button', { name: /^Rent/ })).toBeNull();
  });

  test('assign sheet sets assignment and RTA updates', async () => {
    const { repo, ids } = await mount();
    await fireEvent.press(await screen.findByRole('button', { name: 'Groceries, available 182,500' }));
    const sheet = await screen.findByTestId('assign-sheet');
    expect(within(sheet).getByText('Groceries')).toBeTruthy();
    expect(within(sheet).getByText('Available')).toBeTruthy();
    // pre-filled with the current assignment; replace with 250,000
    for (let i = 0; i < 6; i++) await fireEvent.press(within(sheet).getByLabelText('Delete digit'));
    await fireEvent.press(within(sheet).getByText('2'));
    await fireEvent.press(within(sheet).getByText('5'));
    await fireEvent.press(within(sheet).getByRole('button', { name: '0' }));
    await fireEvent.press(within(sheet).getByText('000'));
    await fireEvent.press(within(sheet).getByRole('button', { name: 'Assign' }));
    expect(await screen.findByText('IQD 300,000')).toBeTruthy();
    expect(await assigned(repo, ids.Groceries)).toBe(250_000);
    expect(screen.queryByTestId('assign-sheet')).toBeNull();
  });

  test('cover overspending moves from chosen category', async () => {
    const { repo, ids } = await mount();
    await fireEvent.press(await screen.findByRole('button', { name: 'Fuel, available −10,000' }));
    const sheet = await screen.findByTestId('assign-sheet');
    expect(within(sheet).queryByRole('button', { name: 'Move money' })).toBeNull();
    await fireEvent.press(within(sheet).getByRole('button', { name: 'Cover overspending' }));
    const mover = await screen.findByTestId('move-sheet');
    await fireEvent.press(within(mover).getByRole('button', { name: 'From Groceries' }));
    expect(within(mover).getByText('10,000')).toBeTruthy(); // default amount = min(10,000, 182,500)
    await fireEvent.press(within(mover).getByRole('button', { name: 'Confirm' }));
    await waitFor(async () => expect(await assigned(repo, ids.Groceries)).toBe(190_000));
    expect(await assigned(repo, ids.Fuel)).toBe(10_000);
    expect(await screen.findByRole('button', { name: 'Fuel, available 0' })).toBeTruthy();
  });

  test('move money sends available to a chosen destination', async () => {
    const { repo, ids } = await mount();
    await fireEvent.press(await screen.findByRole('button', { name: 'Groceries, available 182,500' }));
    await fireEvent.press(within(await screen.findByTestId('assign-sheet')).getByRole('button', { name: 'Move money' }));
    const mover = await screen.findByTestId('move-sheet');
    await fireEvent.press(within(mover).getByRole('button', { name: 'To Rent' }));
    await fireEvent.press(within(mover).getByRole('button', { name: 'Confirm' }));
    await waitFor(async () => expect(await assigned(repo, ids.Groceries)).toBe(17_500));
    expect(await assigned(repo, ids.Rent)).toBe(482_500);
  });

  test('negative RTA shows warning copy', async () => {
    const { services, ids } = await mount();
    await act(async () => {
      await services.assign(ids.Groceries, MONTH, 600_000);
    });
    expect(await screen.findByText('Assigned too much — take some back')).toBeTruthy();
    expect(screen.getByText('IQD −50,000')).toBeTruthy();
  });

  test('auto-assign applies Underfunded atomically and disables empty choices', async () => {
    const { repo, ids } = await mount();
    await screen.findByText('IQD 350,000');
    await fireEvent.press(screen.getByRole('button', { name: 'Assign' }));
    const sheet = await screen.findByTestId('auto-sheet');
    expect(within(sheet).getByText('200,000')).toBeTruthy();
    expect(within(sheet).getByRole('button', { name: /^Assigned last month/ }).props.accessibilityState.disabled).toBe(true);
    await fireEvent.press(within(sheet).getByRole('button', { name: /^Underfunded/ }));
    expect(await screen.findByText('IQD 150,000')).toBeTruthy();
    expect(await assigned(repo, ids.Rent)).toBe(500_000);
    expect(screen.queryByTestId('auto-sheet')).toBeNull();
  });

  test('needs-category row, system categories hidden, and navigation', async () => {
    const { services, repo } = await mount();
    await screen.findByText('IQD 350,000');
    expect(screen.queryByRole('button', { name: 'Needs a category' })).toBeNull();
    expect(screen.queryByText('RATE CHANGE')).toBeNull();
    expect(screen.queryByText('SYSTEM')).toBeNull();
    expect(screen.queryByRole('button', { name: /^(Inflow: )?Ready to Assign, available/ })).toBeNull();
    expect(screen.getByText('FEES & CHARGES')).toBeTruthy(); // bank fees is shown
    expect(screen.getByRole('button', { name: 'Bank fees, available 0' })).toBeTruthy();
    const [account] = await repo.list<{ id: string }>('accounts');
    await act(async () => {
      await services.addTransaction({ accountId: account.id, date: today(), amount: -5_000 });
    });
    await fireEvent.press(await screen.findByRole('button', { name: 'Needs a category' }));
    expect(mockPush).toHaveBeenCalledWith({ pathname: '/(tabs)/accounts', params: { filter: 'needs-category' } });
    await fireEvent.press(screen.getByRole('button', { name: 'Edit plan' }));
    expect(mockPush).toHaveBeenCalledWith('/categories');
    await fireEvent.press(screen.getByRole('button', { name: 'Add transaction' }));
    expect(mockPush).toHaveBeenCalledWith('/add');
  });

  test('search narrows rows by name', async () => {
    await mount();
    await screen.findByText('IQD 350,000');
    await fireEvent.press(screen.getByRole('button', { name: 'Search' }));
    await fireEvent.changeText(screen.getByLabelText('Search categories'), 'gro');
    expect(screen.getByRole('button', { name: /^Groceries/ })).toBeTruthy();
    expect(screen.queryByRole('button', { name: /^Rent/ })).toBeNull();
    // closing the search box clears the filter
    await fireEvent.press(screen.getByRole('button', { name: 'Search' }));
    expect(screen.getByRole('button', { name: /^Rent/ })).toBeTruthy();
    expect(screen.getByRole('button', { name: /^Fuel/ })).toBeTruthy();
  });

  test('shows an empty state when nothing matches', async () => {
    await mount();
    await screen.findByText('IQD 350,000');
    await fireEvent.press(screen.getByRole('button', { name: 'Search' }));
    await fireEvent.changeText(screen.getByLabelText('Search categories'), 'zzz');
    expect(screen.getByText('No categories match.')).toBeTruthy();
  });

  test('keeps the header while another month loads', async () => {
    await mount();
    await screen.findByText('IQD 350,000');
    await fireEvent.press(screen.getByRole('button', { name: 'Next month' }));
    expect(screen.getByRole('button', { name: 'Next month' })).toBeTruthy();
    expect(screen.getByRole('button', { name: 'Search' })).toBeTruthy();
    expect(await screen.findByText('Ready to Assign')).toBeTruthy();
  });

  test('a negative assignment pre-fills the keypad so Assign does not silently zero it', async () => {
    const { services, ids } = await mount();
    await act(async () => {
      await services.assign(ids.Fuel, MONTH, -4_000);
    });
    await fireEvent.press(await screen.findByRole('button', { name: /^Fuel/ }));
    const sheet = await screen.findByTestId('assign-sheet');
    expect(within(sheet).getByText('IQD −4,000')).toBeTruthy();
  });

  test('needs-category row sits above the banner', async () => {
    const { services, repo } = await mount();
    const [account] = await repo.list<{ id: string }>('accounts');
    await act(async () => {
      await services.addTransaction({ accountId: account.id, date: today(), amount: -5_000 });
    });
    await screen.findByRole('button', { name: 'Needs a category' });
    const texts: string[] = [];
    const walk = (n: any) => {
      if (typeof n === 'string') texts.push(n);
      else if (n) [].concat(n.children ?? n).forEach(walk);
    };
    walk(screen.toJSON());
    expect(texts.indexOf('Needs a category')).toBeGreaterThanOrEqual(0);
    expect(texts.indexOf('Needs a category')).toBeLessThan(texts.indexOf('Ready to Assign'));
    expect(texts.indexOf('Needs a category')).toBeLessThan(texts.indexOf('All'));
  });

  test('I9: Money owed rows show "owes you X" (lent − repaid, all months), never overspent', async () => {
    const { services, repo } = await mount();
    const lastMonthDate = (() => {
      const d = new Date();
      d.setDate(1);
      d.setMonth(d.getMonth() - 1);
      return today(d);
    })();
    await act(async () => {
      const owed = (await repo.list<CategoryGroup>('category_groups')).find((g) => g.name === 'Money owed')!;
      const karwan = await services.createCategory({ groupId: owed.id, name: 'Lent to Karwan' });
      const sara = await services.createCategory({ groupId: owed.id, name: 'Lent to Sara' });
      const [cash] = await repo.list<Account>('accounts');
      await services.addTransaction({ accountId: cash.id, date: lastMonthDate, amount: -100_000, categoryId: karwan.id });
      await services.addTransaction({ accountId: cash.id, date: today(), amount: 40_000, categoryId: karwan.id });
      await services.addTransaction({ accountId: cash.id, date: today(), amount: -5_000, categoryId: sara.id });
      await services.addTransaction({ accountId: cash.id, date: today(), amount: 5_000, categoryId: sara.id });
    });
    const karwanRow = await screen.findByRole('button', { name: 'Lent to Karwan, owes you 60,000' });
    expect(within(karwanRow).getByText('owes you 60,000')).toBeTruthy();
    expect(within(karwanRow).getByText('owes you 60,000')).toHaveStyle({ color: '#3A404A' }); // neutral ink-2
    expect(within(screen.getByRole('button', { name: 'Lent to Sara, settled' })).getByText('settled')).toBeTruthy();
    // Only Fuel counts as overspent; the lending month never does.
    await fireEvent.press(screen.getByRole('button', { name: 'Overspent 1' }));
    expect(screen.queryByRole('button', { name: /Lent to Karwan/ })).toBeNull();
    expect(screen.getByRole('button', { name: /^Fuel/ })).toBeTruthy();
  });

  describe('badges and folding', () => {
    /** The heading of the group that holds the named category. */
    async function groupOf(repo: Repository, ids: Record<string, string>, name: string) {
      const cat = (await repo.list<Category>('categories')).find((c) => c.id === ids[name])!;
      return (await repo.list<CategoryGroup>('category_groups')).find((g) => g.id === cat.groupId)!.name;
    }

    test('category rows render a badge with the category\'s icon', async () => {
      await mount();
      const row = await screen.findByRole('button', { name: 'Groceries, available 182,500' });
      // Groceries default icon is shopping-cart (Feather glyph rendered as text in tests)
      // The badge is hidden from accessibility, so look it up including hidden elements.
      expect(within(row).getByText(render_glyph('shopping-cart'), { includeHiddenElements: true })).toBeTruthy();
    });

    test('tapping a group heading hides its rows and shows the group total; tapping again shows them', async () => {
      const { repo, ids } = await mount();
      await screen.findByRole('button', { name: 'Groceries, available 182,500' });
      const group = await groupOf(repo, ids, 'Groceries');
      const heading = screen.getByRole('button', { name: `Fold ${group}` });
      expect(within(heading).getByText('▾')).toBeTruthy();
      await fireEvent.press(heading);
      expect(screen.queryByRole('button', { name: /^Groceries/ })).toBeNull();
      const folded = screen.getByRole('button', { name: `Unfold ${group}` });
      expect(within(folded).getByText('▸')).toBeTruthy();
      expect(within(folded).getByText(group.toUpperCase())).toBeTruthy();
      expect(within(folded).getByText('172,500')).toBeTruthy(); // Groceries 182,500 + Fuel −10,000
      await fireEvent.press(folded);
      expect(screen.getByRole('button', { name: 'Groceries, available 182,500' })).toBeTruthy();
    });

    test('a folded group holding an overspent category shows its total in the overspent colour', async () => {
      const { repo, ids, services } = await mount();
      await screen.findByRole('button', { name: /^Fuel/ });
      const [cash] = await repo.list<Account>('accounts');
      await act(async () => {
        await services.addTransaction({ accountId: cash.id, date: today(), amount: -200_000, categoryId: ids.Fuel });
      });
      const group = await groupOf(repo, ids, 'Fuel');
      await fireEvent.press(await screen.findByRole('button', { name: `Fold ${group}` }));
      const folded = screen.getByRole('button', { name: `Unfold ${group}` });
      expect(within(folded).getByText('−27,500')).toHaveStyle({ color: '#A3261F' });
    });

    test('a folded Money owed group with a negative total (you owe them) is never red', async () => {
      const { services, repo } = await mount();
      await act(async () => {
        const owed = (await repo.list<CategoryGroup>('category_groups')).find((g) => g.name === 'Money owed')!;
        const karwan = await services.createCategory({ groupId: owed.id, name: 'Lent to Karwan' });
        const [cash] = await repo.list<Account>('accounts');
        await services.addTransaction({ accountId: cash.id, date: today(), amount: 50_000, categoryId: karwan.id });
      });
      await fireEvent.press(await screen.findByRole('button', { name: 'Fold Money owed' }));
      const folded = screen.getByRole('button', { name: 'Unfold Money owed' });
      expect(within(folded).getByText('−50,000')).toHaveStyle({ color: '#3A404A' }); // neutral ink-2, not overspent red
    });

    test('tapping a group heading while a search is active does nothing (no hidden fold)', async () => {
      const { repo, ids } = await mount();
      await screen.findByRole('button', { name: 'Groceries, available 182,500' });
      const group = await groupOf(repo, ids, 'Groceries');
      await fireEvent.press(screen.getByRole('button', { name: 'Search' }));
      await fireEvent.changeText(screen.getByLabelText('Search categories'), 'groc');
      await fireEvent.press(screen.getByRole('button', { name: `Fold ${group}` }));
      expect(screen.getByRole('button', { name: 'Groceries, available 182,500' })).toBeTruthy();
      await fireEvent.press(screen.getByRole('button', { name: 'Search' })); // closing clears the search
      expect(screen.getByRole('button', { name: `Fold ${group}` })).toBeTruthy();
      expect(screen.getByRole('button', { name: 'Groceries, available 182,500' })).toBeTruthy();
    });

    test('tapping a group heading while a filter is active does nothing (no hidden fold)', async () => {
      const { repo, ids } = await mount();
      await screen.findByRole('button', { name: /^Fuel/ });
      const group = await groupOf(repo, ids, 'Fuel');
      await fireEvent.press(screen.getByRole('button', { name: 'Overspent 1' }));
      await fireEvent.press(screen.getByRole('button', { name: `Fold ${group}` }));
      await fireEvent.press(screen.getByRole('button', { name: 'All' }));
      expect(screen.getByRole('button', { name: `Fold ${group}` })).toBeTruthy();
      expect(screen.getByRole('button', { name: 'Groceries, available 182,500' })).toBeTruthy();
    });

    test('folded state survives remount', async () => {
      const { repo, ids, setShow } = await mount();
      await screen.findByRole('button', { name: 'Groceries, available 182,500' });
      const group = await groupOf(repo, ids, 'Groceries');
      await fireEvent.press(screen.getByRole('button', { name: `Fold ${group}` }));
      expect(screen.queryByRole('button', { name: /^Groceries/ })).toBeNull();
      await act(async () => setShow(false));
      await act(async () => setShow(true));
      await screen.findByRole('button', { name: `Unfold ${group}` });
      expect(screen.queryByRole('button', { name: /^Groceries/ })).toBeNull();
    });

    test('Overspent filter shows rows of a folded group', async () => {
      const { repo, ids } = await mount();
      await screen.findByRole('button', { name: /^Fuel/ });
      const group = await groupOf(repo, ids, 'Fuel');
      await fireEvent.press(screen.getByRole('button', { name: `Fold ${group}` }));
      expect(screen.queryByRole('button', { name: /^Fuel/ })).toBeNull();
      await fireEvent.press(screen.getByRole('button', { name: 'Overspent 1' }));
      expect(screen.getByRole('button', { name: /^Fuel/ })).toBeTruthy();
    });
  });

  describe('Coming up', () => {
    const T = today();
    /** Gym −25,000 weekly from today+3 and Rent −400,000 monthly from today+40, both on Cash. */
    async function withSchedules() {
      const ctx = await mount();
      const [cash] = await ctx.repo.list<Account>('accounts');
      let gym = '';
      let rent = '';
      await act(async () => {
        gym = (
          await ctx.services.createSchedule({
            accountId: cash.id,
            amount: -25_000,
            name: 'Gym',
            categoryId: ctx.ids.Fuel,
            rule: { freq: 'week', every: 1 },
            startDate: shiftDays(T, 3),
            remind: false,
          })
        ).id;
        rent = (
          await ctx.services.createSchedule({
            accountId: cash.id,
            amount: -400_000,
            name: 'Rent',
            rule: { freq: 'month', every: 1 },
            startDate: shiftDays(T, 40),
            remind: false,
          })
        ).id;
      });
      await screen.findByTestId('coming-up');
      return { ...ctx, gym, rent };
    }
    const rowIds = () =>
      within(screen.getByTestId('coming-up'))
        .queryAllByTestId(/^upcoming-/)
        .map((r) => r.props.testID);

    test('Coming up lists the next 30 days soonest first with name, amount and account', async () => {
      const { gym } = await withSchedules();
      await waitFor(() =>
        expect(rowIds()).toEqual([3, 10, 17, 24].map((n) => `upcoming-${gym}-${shiftDays(T, n)}`)),
      );
      const row = screen.getByTestId(`upcoming-${gym}-${shiftDays(T, 3)}`);
      expect(within(row).getByText('Gym')).toBeTruthy();
      expect(within(row).getByText('IQD 25,000')).toBeTruthy();
      expect(within(row).getByText('Cash')).toBeTruthy();
      const [y, m, d] = shiftDays(T, 3).split('-').map(Number);
      const month = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'][m - 1];
      expect(within(row).getByText(`${d} ${month} ${y}`)).toBeTruthy();
      // Fuel's badge (truck icon by default) is shown.
      expect(within(row).getByText(render_glyph('truck'), { includeHiddenElements: true })).toBeTruthy();
    });

    test("Enter now and Skip appear only on a schedule's next occurrence", async () => {
      const { gym } = await withSchedules();
      const next = await screen.findByTestId(`upcoming-${gym}-${shiftDays(T, 3)}`);
      expect(within(next).getByRole('button', { name: 'Enter now' })).toBeTruthy();
      expect(within(next).getByRole('button', { name: 'Skip' })).toBeTruthy();
      const later = screen.getByTestId(`upcoming-${gym}-${shiftDays(T, 10)}`);
      expect(within(later).queryByRole('button', { name: 'Enter now' })).toBeNull();
      expect(within(later).queryByRole('button', { name: 'Skip' })).toBeNull();
    });

    test('Enter now creates the row; Skip moves the next date', async () => {
      const { gym, repo } = await withSchedules();
      const next = await screen.findByTestId(`upcoming-${gym}-${shiftDays(T, 3)}`);
      await fireEvent.press(within(next).getByRole('button', { name: 'Enter now' }));
      await waitFor(async () => {
        const rows = await repo.list<Transaction>('transactions', { scheduleId: gym });
        expect(rows).toHaveLength(1);
        expect(rows[0]).toMatchObject({ date: T, amount: -25_000, approved: true });
      });
      await waitFor(() => expect(screen.queryByTestId(`upcoming-${gym}-${shiftDays(T, 3)}`)).toBeNull());
      const second = screen.getByTestId(`upcoming-${gym}-${shiftDays(T, 10)}`);
      await fireEvent.press(within(second).getByRole('button', { name: 'Skip' }));
      await waitFor(async () =>
        expect((await repo.get<ScheduledTransaction>('scheduled_transactions', gym))!.nextDate).toBe(shiftDays(T, 17)),
      );
      await waitFor(() => expect(screen.queryByTestId(`upcoming-${gym}-${shiftDays(T, 10)}`)).toBeNull());
      expect(await repo.list<Transaction>('transactions', { scheduleId: gym })).toHaveLength(1);
    });

    test('tapping a row opens /schedule/<id>', async () => {
      const { gym } = await withSchedules();
      const row = await screen.findByTestId(`upcoming-${gym}-${shiftDays(T, 10)}`);
      await fireEvent.press(within(row).getByRole('button', { name: /^Gym/ }));
      expect(mockPush).toHaveBeenCalledWith(`/schedule/${gym}`);
    });

    test('no schedules → no Coming up section', async () => {
      await mount();
      await screen.findByText('IQD 350,000');
      expect(screen.queryByTestId('coming-up')).toBeNull();
      expect(screen.queryByRole('button', { name: /Coming up$/ })).toBeNull();
    });

    test('Coming up folds and stays folded', async () => {
      const { gym, setShow, deviceDb } = await withSchedules();
      await screen.findByTestId(`upcoming-${gym}-${shiftDays(T, 3)}`);
      await fireEvent.press(screen.getByRole('button', { name: 'Fold Coming up' }));
      expect(screen.queryByTestId(`upcoming-${gym}-${shiftDays(T, 3)}`)).toBeNull();
      expect(screen.getByRole('button', { name: 'Unfold Coming up' })).toBeTruthy();
      await waitFor(async () =>
        expect(JSON.parse((await getSetting(deviceDb.opened[0], 'plan.folded')) ?? '[]')).toContain('coming-up'),
      );
      await act(async () => setShow(false));
      await act(async () => setShow(true));
      await screen.findByRole('button', { name: 'Unfold Coming up' });
      expect(screen.queryByTestId(`upcoming-${gym}-${shiftDays(T, 3)}`)).toBeNull();
      await fireEvent.press(screen.getByRole('button', { name: 'Unfold Coming up' }));
      expect(screen.getByTestId(`upcoming-${gym}-${shiftDays(T, 3)}`)).toBeTruthy();
    });
  });
});

test('payments from the payment apps show as a card, only while one waits', async () => {
  const { services, repo } = await mount();
  await screen.findByText('Groceries');
  expect(screen.queryByTestId('captured-card')).toBeNull();
  const [cash] = await repo.list<Account>('accounts');
  await act(async () => {
    await services.addTransaction({ id: 'c1', accountId: cash.id, date: today(), amount: -4_000, approved: false, categorySource: 'captured' });
  });
  expect(within(await screen.findByTestId('captured-card')).getByText('1 to approve')).toBeTruthy();
  await act(async () => services.approveTransaction('c1'));
  await waitFor(() => expect(screen.queryByTestId('captured-card')).toBeNull());
});
