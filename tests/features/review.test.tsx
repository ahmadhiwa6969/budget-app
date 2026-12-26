import React from 'react';
import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react-native';
import type { Repository } from '../../src/data/repository';
import { today } from '../../src/data/serviceUtils';
import type { Services } from '../../src/data/services';
import { monthLabel } from '../../src/domain/forecast';
import { addMonths } from '../../src/domain/reports';
import type { Category, Transaction } from '../../src/domain/types';
import { DataProvider, useDataReady, useRepo, useServices } from '../../src/features/data';
import { PlanScreen } from '../../src/features/plan/PlanScreen';
import { ReviewCard } from '../../src/features/review/ReviewCard';
import { ReviewScreen } from '../../src/features/review/ReviewScreen';
import { REVIEW_CARD_KEY } from '../../src/features/review/useReviewCard';
import { SessionProvider } from '../../src/features/session';
import { type TipStore, useTipStore } from '../../src/ui/components';
import { testDeviceDb } from '../support/sessionFakes';

jest.mock('../../src/platform/fx', () => ({ fetchLiveRates: jest.fn(async () => ({})) }));

const mockPush = jest.fn();
const mockBack = jest.fn();
const mockReplace = jest.fn();
const mockDismissTo = jest.fn();
let mockCanGoBack = true;
jest.mock('expo-router', () => ({
  ...jest.requireActual('expo-router'),
  useFocusEffect: (cb: () => void) => jest.requireActual('react').useEffect(() => cb(), [cb]),
  useRouter: () => ({ push: mockPush, back: mockBack, replace: mockReplace, dismissTo: mockDismissTo, canGoBack: () => mockCanGoBack }),
}));

type Out = { services?: Services; repo?: Repository; tips?: TipStore; show?: (ui: React.ReactNode) => void };
function Probe({ out }: { out: Out }) {
  return useDataReady() ? <Inner out={out} /> : null;
}
function Inner({ out }: { out: Out }) {
  out.services = useServices();
  out.repo = useRepo();
  out.tips = useTipStore();
  const [ui, setUi] = React.useState<React.ReactNode>(null);
  out.show = setUi;
  return <>{ui}</>;
}

type Seeded = { services: Services; repo: Repository; tips: TipStore; ids: Record<string, string>; cashId: string; show: (ui: React.ReactNode) => Promise<void> };

/**
 * Cash (IQD, start 0); income +1,000,000 on 2026-11-01; Groceries −250,000 at City Center on 2026-11-12
 * and −100,000 at Hiwa Market on 2026-10-05; no assignments. `more` adds rows before `ui` renders.
 */
async function mount(ui: React.ReactNode, more?: (s: Seeded) => Promise<unknown>): Promise<Seeded> {
  const out: Out = {};
  await render(
    <SessionProvider client={null} deviceDb={testDeviceDb({ 'budget.id': 'b1' })}>
      <DataProvider>
        <Probe out={out} />
      </DataProvider>
    </SessionProvider>,
  );
  await waitFor(() => expect(out.services).toBeDefined());
  const { services, repo, tips } = out as Required<Out>;
  const ids: Record<string, string> = {};
  const show = async (next: React.ReactNode) => {
    await act(async () => out.show!(next));
  };
  let seeded!: Seeded;
  await act(async () => {
    await services.seedBudget('Home', ['Groceries', 'Rent']);
    for (const c of await repo.list<Category>('categories')) ids[c.systemKey === 'rta' ? 'rta' : c.name] = c.id;
    const { id: cashId } = await services.createAccount({ name: 'Cash', type: 'cash', currency: 'IQD', startingBalance: 0 });
    await services.addTransaction({ accountId: cashId, date: '2026-11-01', amount: 1_000_000, categoryId: ids.rta });
    await services.addTransaction({ accountId: cashId, date: '2026-11-12', amount: -250_000, categoryId: ids.Groceries, payeeName: 'City Center' });
    await services.addTransaction({ accountId: cashId, date: '2026-10-05', amount: -100_000, categoryId: ids.Groceries, payeeName: 'Hiwa Market' });
    seeded = { services, repo, tips, ids, cashId, show };
    await more?.(seeded);
  });
  await show(ui);
  return seeded;
}

const press = (name: string | RegExp) => fireEvent.press(screen.getByRole('button', { name }));
const findTitle = (name: string) => screen.findByRole('header', { name });

beforeEach(() => {
  mockCanGoBack = true;
  jest.clearAllMocks();
});
afterEach(() => jest.useRealTimers());

describe('review screen', () => {
  test('November: totals, changes, unplanned note, biggest, new payees, RTA', async () => {
    await mount(<ReviewScreen month="2026-11" />);
    expect(await screen.findByTestId('review-summary')).toHaveTextContent(
      /Income.*IQD 1,000,000.*Spending.*IQD 250,000.*Net.*IQD \+750,000/,
    );
    expect(screen.getByRole('header', { name: 'Your November 2026' })).toBeTruthy();
    expect(screen.getByTestId('review-changes')).toHaveTextContent(/Changes vs October 2026.*Groceries.*IQD \+150,000 · \+150%/);
    expect(screen.getByText('No category went down.')).toBeTruthy();
    expect(screen.getByText('Nothing was assigned in November 2026, so there is no plan to compare against.')).toBeTruthy();
    expect(screen.getByTestId('review-new-payees')).toHaveTextContent(/City Center.*IQD −250,000/);
    expect(screen.getByTestId('review-new-payees')).not.toHaveTextContent(/Hiwa Market/);
    expect(screen.getByText('Left unassigned at the end of November 2026: IQD 900,000')).toBeTruthy();
    expect(screen.getByText('Ready to Assign now: IQD 650,000')).toBeTruthy();
  });

  test('Assign it returns to the open Plan tab; a biggest expense opens the row', async () => {
    const { repo } = await mount(<ReviewScreen month="2026-11" />);
    const tx = (await repo.list<Transaction>('transactions', { date: '2026-11-12' }))[0];
    await screen.findByTestId('review-summary');
    await press('Assign it');
    expect(mockDismissTo).toHaveBeenCalledWith('/(tabs)/plan');
    expect(mockPush).not.toHaveBeenCalled();
    await press(/^City Center, IQD 250,000, 12 Nov 2026/);
    expect(mockPush).toHaveBeenCalledWith({ pathname: '/add', params: { id: tx.id } });
  });

  test('what has no category yet is said, with the way to it; without any, nothing is', async () => {
    const { services, cashId, repo, ids } = await mount(<ReviewScreen month="2026-11" />);
    await screen.findByTestId('review-summary');
    expect(screen.queryByTestId('review-uncategorised')).toBeNull();
    await act(async () => void (await services.addTransaction({ accountId: cashId, date: '2026-11-13', amount: -25_000 })));
    const card = await screen.findByTestId('review-uncategorised');
    expect(card).toHaveTextContent(/^Needs a categorySpentIQD 25,000/);
    expect(card).toHaveTextContent(/Income, Spending and the categories below leave it out\. Ready to Assign counts it\./);
    expect(card).not.toHaveTextContent(/Received/);
    await act(async () => void (await services.addTransaction({ accountId: cashId, date: '2026-11-14', amount: 4_000 })));
    await waitFor(() => expect(card).toHaveTextContent(/ReceivedIQD 4,000/));
    await press('Choose categories');
    expect(mockDismissTo).toHaveBeenCalledWith({ pathname: '/(tabs)/accounts', params: { filter: 'needs-category', month: '2026-11' } });
    await act(async () => {
      for (const t of await repo.list<Transaction>('transactions')) if (t.kind === 'normal' && !t.categoryId) await services.updateTransaction(t.id, { categoryId: ids.Rent });
    });
    await waitFor(() => expect(screen.queryByTestId('review-uncategorised')).toBeNull());
  });

  test('a planned month: drops, a new category, overspending, a USD expense and an over-assigned budget', async () => {
    await mount(<ReviewScreen month="2026-11" />, async ({ services, ids }) => {
      const usd = await services.createAccount({ name: 'Dollars', type: 'cash', currency: 'USD', startingBalance: 0 });
      await services.addTransaction({ accountId: usd.id, date: '2026-11-20', amount: -10_000, rateMilli: 1_320_000, categoryId: ids.Rent, payeeName: 'Landlord' });
      await services.addTransaction({ accountId: usd.id, date: '2026-10-20', amount: -30_000, rateMilli: 1_320_000, categoryId: ids.Groceries, payeeName: 'Hiwa Market' });
      await services.assign(ids.Groceries, '2026-11', 200_000);
      await services.assign(ids.Rent, '2026-11', 700_000);
    });
    // Groceries: 100,000 + 396,000 in October, 250,000 in November.
    const changes = within(await screen.findByTestId('review-changes'));
    expect(changes.getByLabelText('Rent, IQD +132,000 · new')).toBeTruthy();
    expect(changes.getByLabelText('Groceries, IQD −246,000 · −50%')).toBeTruthy();
    expect(screen.getByTestId('review-overspent')).toHaveTextContent('OverspentGroceriesIQD 50,000 over');
    await press('Landlord, USD 100.00 · IQD 132,000, 20 Nov 2026');
    expect(mockPush).toHaveBeenCalledTimes(1);
    // 1,000,000 income − 900,000 assigned − 496,000 overspent in October − 50,000 overspent in November.
    expect(screen.getByText('Ready to Assign is short by IQD 446,000.')).toBeTruthy();
    expect(screen.queryByText('Everything is assigned now.')).toBeNull();
    expect(screen.queryByRole('button', { name: 'Assign it' })).toBeNull();
  });

  test('exactly zero left says everything is assigned', async () => {
    // 1,000,000 income − 100,000 overspent in October − 900,000 assigned.
    await mount(<ReviewScreen month="2026-11" />, ({ services, ids }) => services.assign(ids.Groceries, '2026-11', 900_000));
    expect(await screen.findByText('Everything is assigned now.')).toBeTruthy();
    expect(screen.queryByText(/short by/)).toBeNull();
    expect(screen.queryByRole('button', { name: 'Assign it' })).toBeNull();
  });

  test('a planned month with no overspending says so', async () => {
    await mount(<ReviewScreen month="2026-11" />, ({ services, ids }) => services.assign(ids.Groceries, '2026-11', 300_000));
    expect(await screen.findByText('No category was overspent.')).toBeTruthy();
  });

  test('five new payees are listed, then a count', async () => {
    await mount(<ReviewScreen month="2026-11" />, async ({ services, ids, cashId }) => {
      for (const n of [1, 2, 3, 4, 5, 6])
        await services.addTransaction({ accountId: cashId, date: `2026-11-1${n + 2}`, amount: -1_000, categoryId: ids.Rent, payeeName: `Shop ${n}` });
    });
    const card = within(await screen.findByTestId('review-new-payees'));
    expect(card.getByText('Shop 4')).toBeTruthy();
    expect(card.queryByText('Shop 5')).toBeNull();
    expect(card.getByText('and 2 more')).toBeTruthy();
  });

  test('month picker stays within the data and the current month', async () => {
    await mount(<ReviewScreen month="2026-10" />);
    await screen.findByTestId('review-summary');
    await press('Previous month');
    expect(screen.getByRole('header', { name: 'Your October 2026' })).toBeTruthy();
    await press('Next month');
    expect(await findTitle('Your November 2026')).toBeTruthy();
  });

  test('the current month says so far, and Next month stops there', async () => {
    const current = today().slice(0, 7);
    await mount(<ReviewScreen month={current} />, ({ services, ids, cashId }) =>
      services.addTransaction({ accountId: cashId, date: today(), amount: 50_000, categoryId: ids.rta }),
    );
    expect(await screen.findByText('So far this month.')).toBeTruthy();
    expect(screen.getByText(`Unassigned so far in ${monthLabel(current)}: IQD 700,000`)).toBeTruthy();
    expect(screen.queryByText(/^Left unassigned/)).toBeNull();
    await press('Next month');
    expect(screen.getByRole('header', { name: `Your ${monthLabel(current)}` })).toBeTruthy();
  });

  test('an empty month says so, and the picker steps back into the range', async () => {
    await mount(<ReviewScreen month="2026-08" />);
    expect(await screen.findByText('Nothing was recorded in August 2026.')).toBeTruthy();
    expect(screen.queryByTestId('review-summary')).toBeNull();
    await press('Previous month');
    expect(screen.getByRole('header', { name: 'Your August 2026' })).toBeTruthy();
    await press('Next month');
    expect(await screen.findByText('Nothing was recorded in September 2026.')).toBeTruthy();
  });

  test('opening last month (the default) marks the card handled', async () => {
    const last = addMonths(today().slice(0, 7), -1);
    const { tips } = await mount(<ReviewScreen />);
    expect(await findTitle(`Your ${monthLabel(last)}`)).toBeTruthy();
    await waitFor(async () => expect(await tips.get(REVIEW_CARD_KEY)).toBe(last));
  });

  test('opening another month leaves the card alone', async () => {
    const { tips } = await mount(<ReviewScreen month="2026-10" />);
    await screen.findByTestId('review-summary');
    expect(await tips.get(REVIEW_CARD_KEY)).toBeNull();
  });

  test('Back returns, or goes to Plan when the review was opened directly', async () => {
    await mount(<ReviewScreen month="2026-11" />);
    await press('Back');
    expect(mockBack).toHaveBeenCalledTimes(1);
    mockCanGoBack = false;
    await press('Back');
    expect(mockReplace).toHaveBeenCalledWith('/(tabs)/plan');
  });
});

describe('review card', () => {
  /** Only the clock's date is faked: timers and promises run for real. */
  const setDate = (y: number, m: number, d: number) => {
    jest.useFakeTimers({
      now: new Date(y, m - 1, d, 10),
      doNotFake: [
        'hrtime', 'nextTick', 'performance', 'queueMicrotask', 'requestAnimationFrame', 'cancelAnimationFrame', 'requestIdleCallback',
        'cancelIdleCallback', 'setImmediate', 'clearImmediate', 'setInterval', 'clearInterval', 'setTimeout', 'clearTimeout',
      ],
    });
  };

  test('shows in days 1–7, Open pushes /review, ✕ hides it for good', async () => {
    setDate(2026, 12, 3);
    const { tips, show } = await mount(<ReviewCard />);
    expect(await screen.findByTestId('review-card')).toHaveTextContent(/Your November 2026.*See how November 2026 went\./);
    await press('Open your November 2026 review');
    expect(mockPush).toHaveBeenCalledWith({ pathname: '/review', params: { month: '2026-11' } });
    await press('Dismiss the November 2026 review');
    await waitFor(() => expect(screen.queryByTestId('review-card')).toBeNull());
    expect(await tips.get(REVIEW_CARD_KEY)).toBe('2026-11');
    await show(null);
    await show(<ReviewCard />);
    await act(async () => new Promise((r) => setTimeout(r, 50)));
    expect(screen.queryByTestId('review-card')).toBeNull();
  });

  test('is gone from day 8', async () => {
    setDate(2026, 12, 7);
    const { show } = await mount(<ReviewCard />);
    expect(await screen.findByTestId('review-card')).toBeTruthy();
    await show(null);
    setDate(2026, 12, 8);
    await show(<ReviewCard />);
    await act(async () => new Promise((r) => setTimeout(r, 50)));
    expect(screen.queryByTestId('review-card')).toBeNull();
  });

  test('sits on Plan and goes when the review opens above it', async () => {
    setDate(2026, 12, 3);
    const { show } = await mount(<PlanScreen key="plan" />);
    expect(await screen.findByTestId('review-card')).toBeTruthy();
    await show([<PlanScreen key="plan" />, <ReviewScreen key="review" month="2026-11" />]);
    await waitFor(() => expect(screen.queryByTestId('review-card')).toBeNull());
  });

  /** Transaction-table reads while Plan mounts, and after one write to that table. */
  async function planReads(before?: (s: Seeded) => Promise<unknown>) {
    const seeded = await mount(null, before);
    const list = jest.spyOn(seeded.repo, 'list');
    const reads = () => list.mock.calls.filter(([table]) => table === 'transactions').length;
    const settle = () => act(async () => new Promise((r) => setTimeout(r, 50)));
    await seeded.show(<PlanScreen />);
    await settle();
    const onMount = reads();
    list.mockClear();
    await act(async () => {
      await seeded.services.addTransaction({ accountId: seeded.cashId, date: '2026-12-02', amount: -1_000, categoryId: seeded.ids.Rent });
    });
    await settle();
    const afterWrite = reads();
    list.mockRestore();
    return { onMount, afterWrite };
  }

  // Plan's own two months each read the table once; bill suggestions share those rows.
  test('reads no report data after day 7', async () => {
    setDate(2026, 12, 8);
    expect(await planReads()).toEqual({ onMount: 2, afterWrite: 2 });
    expect(screen.queryByTestId('review-card')).toBeNull();
  });

  test('reads no report data once last month is handled', async () => {
    setDate(2026, 12, 3);
    expect(await planReads(({ tips }) => tips.set(REVIEW_CARD_KEY, '2026-11'))).toEqual({ onMount: 2, afterWrite: 2 });
    expect(screen.queryByTestId('review-card')).toBeNull();
  });

  test('reads report data once while the card can show', async () => {
    setDate(2026, 12, 3);
    expect(await planReads()).toEqual({ onMount: 3, afterWrite: 3 });
    expect(screen.getByTestId('review-card')).toBeTruthy();
  });
});
