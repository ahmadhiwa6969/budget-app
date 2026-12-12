import React from 'react';
import { StyleSheet } from 'react-native';
import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react-native';
import type { Repository } from '../../../src/data/repository';
import { today } from '../../../src/data/serviceUtils';
import type { Services } from '../../../src/data/services';
import type { Account, Assignment, Category, CategoryGroup } from '../../../src/domain/types';
import { DataProvider, useDataReady, useRepo, useServices } from '../../../src/features/data';
import { SessionProvider } from '../../../src/features/session';
import { PlanScreen } from '../../../src/features/plan/PlanScreen';
import { theme } from '../../../src/ui/theme';
import { testDeviceDb } from '../../support/sessionFakes';

const mockPush = jest.fn();
jest.mock('expo-router', () => ({
  ...jest.requireActual('expo-router'),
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
  await render(
    <SessionProvider client={null} deviceDb={testDeviceDb({ 'budget.id': 'b1' })}>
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
  return { services, repo, ids, setShow: out.setShow! };
}


const BANNER = /^Ready to Assign, IQD /;
const NET_WORTH_SENTENCE =
  "Net worth is the money you have plus the money people owe you, minus what you owe. Ready to Assign is only the part of your wallets that doesn't have a job yet.";

describe("where's my money", () => {
  test('tapping the banner opens the sheet; it reads as a sum that reconciles with the banner', async () => {
    await mount();
    await screen.findByText('IQD 350,000');
    const banner = screen.getByRole('button', { name: 'Ready to Assign, IQD 350,000' });
    expect(banner.props.accessibilityHint).toBe('Shows where your money is');
    expect(within(banner).getByText("Where's my money? ›")).toBeTruthy();
    await fireEvent.press(banner);
    const sheet = await screen.findByTestId('wheres-my-money');
    expect(within(sheet).getByRole('button', { name: 'In your wallets, 822,500' })).toBeTruthy();
    // Same sign as the Plan screen's Available (182,500 + 300,000 − 10,000), with the operator in words.
    expect(within(sheet).getByTestId('wmm-in-categories')).toHaveTextContent('472,500');
    expect(within(sheet).getByText(/minus\s*In categories/)).toBeTruthy();
    expect(within(sheet).getByText(/equals\s*Ready to Assign/)).toBeTruthy();
    expect(within(sheet).queryByText('Given a job')).toBeNull();
    expect(within(sheet).getByTestId('wmm-rta')).toHaveTextContent('350,000');
    expect(within(sheet).getByTestId('wmm-net-worth')).toHaveTextContent('IQD 822,500');
    expect(
      within(sheet).getByText(
        "Ready to Assign is the money in your wallets that you haven't given a job yet. Money in categories is still yours — it's waiting for its job.",
      ),
    ).toBeTruthy();
    expect(within(sheet).getByText(NET_WORTH_SENTENCE)).toBeTruthy();
  });

  test('groups expand to their categories (overspent says so); wallets expand to accounts', async () => {
    await mount();
    await fireEvent.press(await screen.findByRole('button', { name: BANNER }));
    const sheet = await screen.findByTestId('wheres-my-money');
    expect(within(sheet).queryByText('Groceries')).toBeNull();
    await fireEvent.press(within(sheet).getByRole('button', { name: 'Everyday, 172,500' }));
    expect(within(sheet).getByText('Groceries')).toBeTruthy();
    expect(within(sheet).getByText('−10,000')).toBeTruthy(); // Fuel, red
    expect(within(sheet).getByText('overspent')).toBeTruthy();
    await fireEvent.press(within(sheet).getByRole('button', { name: 'In your wallets, 822,500' }));
    expect(within(sheet).getByText('Cash')).toBeTruthy();
  });

  test('overspent-only budget: the In categories line and its group share a sign and say it adds back', async () => {
    const { services, repo } = await mount(false);
    await act(async () => {
      await services.seedBudget('Home', ['Fuel']);
      const [fuel] = (await repo.list<Category>('categories')).filter((c) => c.name === 'Fuel');
      const cash = await services.createAccount({ name: 'Cash', type: 'cash', currency: 'IQD', startingBalance: 0 });
      await services.addTransaction({ accountId: cash.id, date: today(), amount: -12_000, categoryId: fuel.id });
    });
    await fireEvent.press(await screen.findByRole('button', { name: BANNER }));
    const sheet = await screen.findByTestId('wheres-my-money');
    expect(within(sheet).getByTestId('wmm-in-categories')).toHaveTextContent('−12,000');
    expect(StyleSheet.flatten(within(sheet).getByTestId('wmm-in-categories').props.style).color).toBe(theme.color.overFg);
    expect(within(sheet).getByRole('button', { name: 'Everyday, −12,000, overspent' })).toBeTruthy();
    expect(within(sheet).getByText('You spent more than you put in these categories, so this adds back.')).toBeTruthy();
    expect(within(sheet).getByTestId('wmm-rta')).toHaveTextContent('0');
  });

  test('lending is its own line, not "Money owed", and people show without "Lent to"', async () => {
    const { services, repo } = await mount();
    await act(async () => {
      const groups = await repo.list<CategoryGroup>('category_groups');
      const owed = groups.find((g) => g.name === 'Money owed')!;
      await services.createCategory({ groupId: owed.id, name: 'Lent to Ali' });
      const ali = (await repo.list<Category>('categories')).find((c) => c.name === 'Lent to Ali')!;
      const [cash] = await repo.list<Account>('accounts');
      await services.addTransaction({ accountId: cash.id, date: today(), amount: -100_000, categoryId: ali.id });
      await services.addTransaction({ accountId: cash.id, date: today(), amount: 30_000, categoryId: ali.id });
    });
    await fireEvent.press(await screen.findByRole('button', { name: BANNER }));
    const sheet = await screen.findByTestId('wheres-my-money');
    expect(within(sheet).queryByText(/Money owed/)).toBeNull(); // the Plan group name is not reused here
    expect(within(sheet).getByText(/^minus [▸▾] Lending in progress$/)).toBeTruthy();
    expect(within(sheet).getByTestId('wmm-lending')).toHaveTextContent('−70,000');
    expect(
      within(sheet).getByText('Money you lend leaves Ready to Assign at the start of next month. A repayment waits here until you assign it.'),
    ).toBeTruthy();
    await fireEvent.press(within(sheet).getByRole('button', { name: 'Lending in progress, −70,000' }));
    expect(within(sheet).getByText('Ali')).toBeTruthy();
    expect(within(sheet).queryByText('Lent to Ali')).toBeNull();
    // wallets 752,500 − in categories 472,500 − lending (−70,000) = 350,000
    expect(within(sheet).getByTestId('wmm-rta')).toHaveTextContent('350,000');
    expect(within(sheet).getByText('People owe you')).toBeTruthy();
  });

  test('another month: no net worth block, one muted line instead', async () => {
    await mount();
    await screen.findByText('IQD 350,000');
    await fireEvent.press(screen.getByRole('button', { name: 'Previous month' }));
    await fireEvent.press(await screen.findByRole('button', { name: BANNER }));
    const sheet = await screen.findByTestId('wheres-my-money');
    expect(within(sheet).getByText('Net worth is shown for the current month.')).toBeTruthy();
    expect(within(sheet).queryByTestId('wmm-net-worth')).toBeNull();
    expect(within(sheet).queryByText('People owe you')).toBeNull();
    expect(within(sheet).queryByText(NET_WORTH_SENTENCE)).toBeNull();
  });

  test('Assign opens the auto-assign sheet, not the explainer', async () => {
    await mount();
    await fireEvent.press(await screen.findByRole('button', { name: 'Assign' }));
    expect(await screen.findByTestId('auto-sheet')).toBeTruthy();
    expect(screen.queryByTestId('wheres-my-money')).toBeNull();
  });

  test('banner when over-assigned names that in its label', async () => {
    const { services, ids } = await mount();
    await act(async () => {
      await services.assign(ids.Fuel, MONTH, 400_000);
    });
    expect(await screen.findByRole('button', { name: 'Assigned too much, IQD −50,000' })).toBeTruthy();
  });
});
