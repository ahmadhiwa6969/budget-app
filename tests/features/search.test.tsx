import React from 'react';
import { act, fireEvent, render, screen, waitFor } from '@testing-library/react-native';
import type { Repository } from '../../src/data/repository';
import { today } from '../../src/data/serviceUtils';
import type { Services } from '../../src/data/services';
import * as searchModule from '../../src/domain/search';
import { EMPTY_FILTERS } from '../../src/domain/search';
import type { Category, Payee } from '../../src/domain/types';
import { DataProvider, useDataReady, useRepo, useServices } from '../../src/features/data';
import { SearchScreen } from '../../src/features/search/SearchScreen';
import { SEARCH_FILTERS_KEY, sanitizeFilters } from '../../src/features/search/useSearchFilters';
import { SessionProvider } from '../../src/features/session';
import { type TipStore, useTipStore } from '../../src/ui/components';
import { shareFile } from '../../src/platform/export';
import { testDeviceDb } from '../support/sessionFakes';

jest.mock('../../src/platform/fx', () => ({ fetchLiveRates: jest.fn(async () => ({})) }));

const mockPush = jest.fn();
const mockBack = jest.fn();
let mockParams: Record<string, string> = {};
jest.mock('expo-router', () => ({
  ...jest.requireActual('expo-router'),
  useRouter: () => ({ push: mockPush, back: mockBack, navigate: jest.fn(), replace: jest.fn() }),
  useLocalSearchParams: () => mockParams,
}));

jest.mock('../../src/platform/export', () => ({ ...jest.requireActual('../../src/platform/export'), shareFile: jest.fn() }));

const LABEL = 'Search payee, memo, category, account or amount';

type Out = { services?: Services; repo?: Repository; tips?: TipStore; setShow?: (v: boolean) => void };
function Probe({ out }: { out: Out }) {
  return useDataReady() ? <Inner out={out} /> : null;
}
function Inner({ out }: { out: Out }) {
  out.services = useServices();
  out.repo = useRepo();
  out.tips = useTipStore();
  const [show, setShow] = React.useState(false);
  out.setShow = setShow;
  return show ? <SearchScreen /> : null;
}

/** Cash (IQD, start 0); Groceries −25,000 at Hiwa Market today; Rent −400,000 with memo December today. */
async function mount() {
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
  await act(async () => {
    await services.seedBudget('Home', ['Groceries', 'Rent']);
    const cats = await repo.list<Category>('categories');
    const id = (name: string) => cats.find((c) => c.name === name)!.id;
    const cash = await services.createAccount({ name: 'Cash', type: 'cash', currency: 'IQD', startingBalance: 0 });
    const date = today();
    await services.addTransaction({ accountId: cash.id, date, amount: -25_000, categoryId: id('Groceries'), payeeName: 'Hiwa Market' });
    await services.addTransaction({ accountId: cash.id, date, amount: -400_000, categoryId: id('Rent'), name: 'December' });
  });
  const hiwa = (await repo.list<Payee>('payees')).find((p) => p.name === 'Hiwa Market')!;
  await act(async () => out.setShow!(true));
  await screen.findByTestId('search-summary');
  return { ...(out as Required<Out>), hiwa };
}

const summary = () => screen.getByTestId('search-summary');
const lastDay = (month: string) =>
  `${month}-${String(new Date(Number(month.slice(0, 4)), Number(month.slice(5, 7)), 0).getDate()).padStart(2, '0')}`;

beforeEach(() => {
  mockParams = {};
  jest.clearAllMocks();
});
afterEach(() => {
  jest.useRealTimers();
  jest.restoreAllMocks();
});

describe('search screen', () => {
  test('lists results newest first with a count and net', async () => {
    await mount();
    expect(summary()).toHaveTextContent('2 transactions · net IQD −425,000');
    expect(screen.getByTestId('search-results')).toBeTruthy();
    expect(screen.getByText('Today')).toBeTruthy();
    expect(screen.getByRole('button', { name: /^Hiwa Market/ })).toBeTruthy();
  });

  test('typing filters after the debounce and amounts with commas match', async () => {
    await mount();
    jest.useFakeTimers();
    await fireEvent.changeText(screen.getByLabelText(LABEL), '25,000');
    expect(summary()).toHaveTextContent('2 transactions · net IQD −425,000'); // not yet
    await act(async () => {
      jest.advanceTimersByTime(150);
    });
    expect(summary()).toHaveTextContent('1 transaction · net IQD −25,000');
  });

  test('no matches shows the empty line', async () => {
    await mount();
    jest.useFakeTimers();
    await fireEvent.changeText(screen.getByLabelText(LABEL), 'zzz');
    await act(async () => {
      jest.advanceTimersByTime(150);
    });
    expect(screen.getByText('No transactions match.')).toBeTruthy();
  });

  test('Export these results shares the visible rows', async () => {
    await mount();
    jest.useFakeTimers();
    await fireEvent.changeText(screen.getByLabelText(LABEL), 'rent');
    await act(async () => {
      jest.advanceTimersByTime(150);
    });
    jest.useRealTimers();
    await fireEvent.press(screen.getByRole('button', { name: 'Export these results' }));
    await waitFor(() => expect(shareFile).toHaveBeenCalledTimes(1));
    expect(shareFile).toHaveBeenCalledWith(`search-${today()}.csv`, expect.stringContaining('Rent,December,-400000'), 'text/csv');
    const csv = (shareFile as jest.Mock).mock.calls[0][1] as string;
    expect(csv.replace('\uFEFF', '').split('\r\n').filter(Boolean)).toHaveLength(2);
  });

  test('tapping a row opens the edit flow', async () => {
    await mount();
    await fireEvent.press(screen.getByRole('button', { name: /^Hiwa Market/ }));
    expect(mockPush).toHaveBeenCalledWith({ pathname: '/add', params: { id: expect.any(String) } });
  });

  test('the Date chip opens a sheet of presets and shows the active one', async () => {
    await mount();
    await fireEvent.press(screen.getByRole('button', { name: 'All time' }));
    for (const label of ['Last month', 'Last 3 months', 'This year', 'Custom']) expect(screen.getByRole('button', { name: label })).toBeTruthy();
    await fireEvent.press(screen.getByRole('button', { name: 'Last month' }));
    expect(screen.getByRole('button', { name: 'Last month' })).toBeSelected();
    expect(summary()).toHaveTextContent('0 transactions · net IQD 0');
    expect(screen.getByText('No transactions match.')).toBeTruthy();
  });

  test('filters are remembered across mounts; query text is not', async () => {
    const { setShow, tips } = await mount();
    await fireEvent.press(screen.getByRole('button', { name: 'All time' }));
    await fireEvent.press(screen.getByRole('button', { name: 'This month' }));
    expect(screen.getByRole('button', { name: 'This month' })).toBeSelected();
    await fireEvent.press(screen.getByRole('button', { name: 'Expense' }));
    await fireEvent.changeText(screen.getByLabelText(LABEL), 'Hiwa');
    await waitFor(async () => expect(JSON.parse((await tips.get(SEARCH_FILTERS_KEY))!)).toMatchObject({ date: 'this_month', type: 'expense' }));
    await act(async () => setShow(false));
    await act(async () => setShow(true));
    expect(await screen.findByRole('button', { name: 'This month', selected: true })).toBeTruthy();
    expect(screen.getByRole('button', { name: 'Expense' })).toBeSelected();
    expect(screen.getByLabelText(LABEL)).toHaveDisplayValue('');
    expect(summary()).toHaveTextContent('2 transactions · net IQD −425,000');
  });

  test('type chips are single-select toggles', async () => {
    await mount();
    await fireEvent.press(screen.getByRole('button', { name: 'Income' }));
    expect(summary()).toHaveTextContent('0 transactions · net IQD 0');
    await fireEvent.press(screen.getByRole('button', { name: 'Expense' }));
    expect(screen.getByRole('button', { name: 'Income' })).not.toBeSelected();
    expect(summary()).toHaveTextContent('2 transactions · net IQD −425,000');
    await fireEvent.press(screen.getByRole('button', { name: 'Expense' }));
    expect(screen.getByRole('button', { name: 'Expense' })).not.toBeSelected();
  });

  test('route params set a payee chip and custom dates without saving them', async () => {
    const month = today().slice(0, 7);
    const ctx = await (async () => {
      // The payee id is only known after seeding, so mount, then remount with the params.
      const m = await mount();
      mockParams = { payee: m.hiwa.id, from: `${month}-01`, to: lastDay(month) };
      await act(async () => m.setShow(false));
      await act(async () => m.setShow(true));
      return m;
    })();
    expect(await screen.findByRole('button', { name: `Remove payee filter Hiwa Market` })).toBeTruthy();
    expect(summary()).toHaveTextContent('1 transaction · net IQD −25,000');
    const mon = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'][Number(month.slice(5, 7)) - 1];
    expect(screen.getByRole('button', { name: `1 ${mon} – ${Number(lastDay(month).slice(8))} ${mon} ${month.slice(0, 4)}` })).toBeSelected();
    expect(screen.getByLabelText(LABEL).props.autoFocus).toBeFalsy();
    expect(await ctx.tips.get(SEARCH_FILTERS_KEY)).toBeNull();
    await fireEvent.press(screen.getByRole('button', { name: 'Remove payee filter Hiwa Market' }));
    expect(summary()).toHaveTextContent('2 transactions · net IQD −425,000');
    await waitFor(async () => expect(await ctx.tips.get(SEARCH_FILTERS_KEY)).not.toBeNull());
    const saved = JSON.parse((await ctx.tips.get(SEARCH_FILTERS_KEY))!);
    expect(saved).toMatchObject({ date: 'custom', from: `${month}-01`, to: lastDay(month) });
    expect(saved.payeeId ?? null).toBeNull();
  });

  test('typing does not rebuild the index', async () => {
    const spy = jest.spyOn(searchModule, 'buildSearchIndex');
    await mount();
    jest.useFakeTimers();
    for (const q of ['H', 'Hi', 'Hiw']) await fireEvent.changeText(screen.getByLabelText(LABEL), q);
    await act(async () => {
      jest.advanceTimersByTime(150);
    });
    expect(summary()).toHaveTextContent('1 transaction · net IQD −25,000');
    expect(spy).toHaveBeenCalledTimes(1);
  });

  test('sanitizeFilters drops stale account and category ids', () => {
    expect(
      sanitizeFilters(
        { date: 'this_month', accountIds: ['gone', 'a1'], category: { kind: 'category', id: 'gone' } },
        { accountIds: new Set(['a1']), categoryIds: new Set(), groupIds: new Set() },
      ),
    ).toEqual({ ...EMPTY_FILTERS, date: 'this_month', accountIds: ['a1'] });
    expect(sanitizeFilters('junk', { accountIds: new Set(), categoryIds: new Set(), groupIds: new Set() })).toEqual(EMPTY_FILTERS);
  });

  test('sanitizeFilters keeps valid custom dates, groups, type and approval, and never a payee', () => {
    const live = { accountIds: new Set<string>(), categoryIds: new Set<string>(), groupIds: new Set(['g1']) };
    expect(
      sanitizeFilters(
        { date: 'custom', from: '2026-12-01', to: '2026-12-15', category: { kind: 'group', id: 'g1' }, type: 'income', needsApproval: true, payeeId: 'p1' },
        live,
      ),
    ).toEqual({ ...EMPTY_FILTERS, date: 'custom', from: '2026-12-01', to: '2026-12-15', category: { kind: 'group', id: 'g1' }, type: 'income', needsApproval: true });
    expect(sanitizeFilters({ date: 'custom', from: 'nope' }, live)).toEqual(EMPTY_FILTERS);
    expect(sanitizeFilters({ date: 'weekly', type: 'gift', needsApproval: 'yes' }, live)).toEqual(EMPTY_FILTERS);
  });
});
