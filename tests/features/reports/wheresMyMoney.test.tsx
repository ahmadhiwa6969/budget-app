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


describe("where's my money", () => {
  test('tapping the banner text opens the sheet and it reconciles with the banner', async () => {
    await mount();
    await screen.findByText('IQD 350,000');
    await fireEvent.press(screen.getByRole('button', { name: "Where's my money" }));
    const sheet = await screen.findByTestId('wheres-my-money');
    expect(within(sheet).getByText('822,500')).toBeTruthy(); // In your wallets
    expect(within(sheet).getByText('−472,500')).toBeTruthy(); // Given a job (182,500 + 300,000 − 10,000)
    expect(within(sheet).getByTestId('wmm-rta')).toHaveTextContent('350,000');
    expect(within(sheet).getByTestId('wmm-net-worth')).toHaveTextContent('IQD 822,500');
    expect(
      within(sheet).getByText(
        "Ready to Assign is the money in your wallets that you haven't given a job yet. Money in categories is still yours — it's waiting for its job.",
      ),
    ).toBeTruthy();
  });

  test('groups expand to their categories; wallets expand to accounts', async () => {
    await mount();
    await fireEvent.press(await screen.findByRole('button', { name: "Where's my money" }));
    const sheet = await screen.findByTestId('wheres-my-money');
    expect(within(sheet).queryByText('Groceries')).toBeNull();
    await fireEvent.press(within(sheet).getByRole('button', { name: 'Everyday, 172,500' }));
    expect(within(sheet).getByText('Groceries')).toBeTruthy();
    expect(within(sheet).getByText('−10,000')).toBeTruthy(); // Fuel, red
    await fireEvent.press(within(sheet).getByRole('button', { name: 'In your wallets' }));
    expect(within(sheet).getByText('Cash')).toBeTruthy();
  });

  test('Assign still opens the auto-assign sheet, not the explainer', async () => {
    await mount();
    await fireEvent.press(await screen.findByRole('button', { name: 'Assign' }));
    expect(screen.queryByTestId('wheres-my-money')).toBeNull();
  });
});
