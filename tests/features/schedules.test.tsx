import React from 'react';
import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react-native';
import type { Repository } from '../../src/data/repository';
import { today } from '../../src/data/serviceUtils';
import type { Services } from '../../src/data/services';
import type { ScheduledTransaction, Transaction } from '../../src/domain/types';
import { DataProvider, useDataReady, useRepo, useServices } from '../../src/features/data';
import { ScheduleEditScreen } from '../../src/features/schedules/ScheduleEditScreen';
import { SessionProvider } from '../../src/features/session';
import { addDays, dateLabel } from '../../src/features/transactions/format';
import { testDeviceDb } from '../support/sessionFakes';

jest.mock('../../src/platform/fx', () => ({ fetchLiveRates: jest.fn(async () => ({})) }));

const mockBack = jest.fn();
jest.mock('expo-router', () => ({
  ...jest.requireActual('expo-router'),
  useRouter: () => ({ back: mockBack, push: jest.fn(), replace: jest.fn(), canGoBack: () => true }),
}));

type Out = { services?: Services; repo?: Repository };
function Probe({ out, children }: { out: Out; children: () => React.ReactNode }) {
  return useDataReady() ? <Inner out={out}>{children}</Inner> : null;
}
function Inner({ out, children }: { out: Out; children: () => React.ReactNode }) {
  out.services = useServices();
  out.repo = useRepo();
  return <>{children()}</>;
}

/** Real SQLite repo and services; `seed` returns the schedule id the screen opens. */
async function mount(seed: (s: Services, repo: Repository) => Promise<string>) {
  const out: Out = {};
  let id: string | null = null;
  const tree = () => (
    <SessionProvider client={null} deviceDb={testDeviceDb({ 'budget.id': 'b1' })}>
      <DataProvider>
        <Probe out={out}>{() => (id ? <ScheduleEditScreen id={id} /> : null)}</Probe>
      </DataProvider>
    </SessionProvider>
  );
  const r = await render(tree());
  await waitFor(() => expect(out.services).toBeDefined());
  const { services, repo } = out as Required<Out>;
  await act(async () => {
    await services.seedBudget('Home', ['Groceries', 'Fuel', 'Rent']);
    id = await seed(services, repo);
  });
  await r.rerender(tree());
  return { services, repo, id: id! };
}

/** Cash and a weekly 5,000 "Gym" expense starting today (today's row is entered). */
const gym = async (s: Services) => {
  const c = await s.createAccount({ name: 'Cash', type: 'cash', currency: 'IQD', startingBalance: 500_000 });
  return (
    await s.createSchedule({ accountId: c.id, amount: -5_000, name: 'Gym', rule: { freq: 'week', every: 1 }, startDate: today(), remind: true })
  ).id;
};
const next = (days: number) => `Next: ${dateLabel(addDays(today(), days))}`;
const press = async (name: string) => fireEvent.press(screen.getByRole('button', { name }));
const userTxs = async (repo: Repository) => (await repo.list<Transaction>('transactions')).filter((t) => t.scheduleId !== null);

async function type(...keys: string[]) {
  const pad = screen.getByTestId('keypad');
  for (const k of keys) await fireEvent.press(k === 'back' ? within(pad).getByLabelText('Delete digit') : within(pad).getByText(k));
}

beforeEach(() => jest.clearAllMocks());

describe('schedule edit screen', () => {
  test('ScheduleEditScreen shows next date, edits amount and rule', async () => {
    const { repo, id } = await mount(gym);
    expect(await screen.findByText(next(7))).toBeTruthy();
    expect(screen.getByRole('header', { name: 'Schedule' })).toBeTruthy();
    expect(screen.getByTestId('amount')).toHaveTextContent('5,000');
    expect(screen.getByLabelText('Name / note')).toHaveDisplayValue('Gym');
    expect(screen.getByRole('button', { name: 'Account, Cash' })).toBeTruthy();
    expect(screen.getByRole('button', { name: 'Repeat, Every week' })).toBeTruthy();
    expect(screen.getByLabelText('Remind me')).toHaveProp('value', true);

    await type('0');
    await press('Repeat, Every week');
    await fireEvent.press(within(await screen.findByTestId('repeat-sheet')).getByRole('button', { name: 'Every month' }));
    await press('Save changes');
    await waitFor(() => expect(mockBack).toHaveBeenCalled());
    const s = (await repo.get<ScheduledTransaction>('scheduled_transactions', id))!;
    // A new rule re-anchors on the old next date.
    expect(s).toMatchObject({ amount: -50_000, rule: { freq: 'month', every: 1 }, startDate: addDays(today(), 7), enteredCount: 0, name: 'Gym' });
  });

  test('the repeat sheet offers no Never for a schedule', async () => {
    await mount(gym);
    await press('Repeat, Every week');
    const sheet = await screen.findByTestId('repeat-sheet');
    expect(within(sheet).queryByRole('button', { name: 'Never' })).toBeNull();
  });

  test('Skip next advances the next date', async () => {
    const { repo, id } = await mount(gym);
    await screen.findByText(next(7));
    await press('Skip next');
    expect(await screen.findByText(next(14))).toBeTruthy();
    expect((await repo.get<ScheduledTransaction>('scheduled_transactions', id))!.enteredCount).toBe(2);
    expect(await userTxs(repo)).toHaveLength(1);
  });

  test("Enter now creates today's row and advances", async () => {
    const { repo } = await mount(gym);
    await screen.findByText(next(7));
    await press('Enter now');
    expect(await screen.findByText(next(14))).toBeTruthy();
    const rows = await userTxs(repo);
    expect(rows).toHaveLength(2);
    expect(rows.every((t) => t.date === today() && t.amount === -5_000 && t.approved)).toBe(true);
  });

  test('Delete schedule asks, then removes it and goes back', async () => {
    const { repo, id } = await mount(gym);
    await screen.findByText(next(7));
    await press('Delete schedule');
    const confirm = await screen.findByTestId('delete-schedule');
    expect(within(confirm).getByText('Delete this schedule?')).toBeTruthy();
    expect(await repo.get('scheduled_transactions', id)).not.toBeNull();
    await fireEvent.press(within(confirm).getByRole('button', { name: 'Delete schedule' }));
    await waitFor(() => expect(mockBack).toHaveBeenCalled());
    expect(await repo.get('scheduled_transactions', id)).toBeNull();
    expect(await userTxs(repo)).toHaveLength(1); // entered rows remain
  });

  test('a finished schedule reads Finished and cannot be skipped or entered', async () => {
    await mount(async (s) => {
      const c = await s.createAccount({ name: 'Cash', type: 'cash', currency: 'IQD', startingBalance: 0 });
      return (
        await s.createSchedule({ accountId: c.id, amount: -5_000, rule: { freq: 'week', every: 1 }, startDate: today(), maxCount: 1, remind: false })
      ).id;
    });
    expect(await screen.findByText('Finished')).toBeTruthy();
    expect(screen.getByRole('button', { name: 'Skip next' })).toBeDisabled();
    expect(screen.getByRole('button', { name: 'Enter now' })).toBeDisabled();
  });

  test('missing schedule shows "This schedule no longer exists."', async () => {
    await mount(async () => 'nope');
    expect(await screen.findByText('This schedule no longer exists.')).toBeTruthy();
    await press('Back');
    expect(mockBack).toHaveBeenCalled();
  });
});
