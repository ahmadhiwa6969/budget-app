import React from 'react';
import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react-native';
import type { Repository } from '../../src/data/repository';
import { today } from '../../src/data/serviceUtils';
import type { Services } from '../../src/data/services';
import type { Account, ScheduledTransaction, Transaction } from '../../src/domain/types';
import { DataProvider, useDataReady, useRepo, useServices } from '../../src/features/data';
import { ReminderBridge } from '../../src/features/schedules/ReminderBridge';
import { NOTIFICATIONS_OFF } from '../../src/features/schedules/RepeatRows';
import { ScheduleEditScreen } from '../../src/features/schedules/ScheduleEditScreen';
import * as notifications from '../../src/platform/notifications';
import { SessionProvider } from '../../src/features/session';
import { addDays, dateLabel } from '../../src/features/transactions/format';
import { testDeviceDb } from '../support/sessionFakes';

jest.mock('../../src/platform/fx', () => ({ fetchLiveRates: jest.fn(async () => ({})) }));

const mockBack = jest.fn();
const mockPush = jest.fn();
jest.mock('expo-router', () => ({
  ...jest.requireActual('expo-router'),
  useRouter: () => ({ back: mockBack, push: mockPush, replace: jest.fn(), canGoBack: () => true }),
}));

/** The device module, with permission and support under the test's control. */
const mockNotify = { supported: true, tap: null as ((scheduleId: string) => void) | null };
jest.mock('../../src/platform/notifications', () => ({
  get notificationsSupported() {
    return mockNotify.supported;
  },
  reminderPermission: jest.fn(async () => 'undetermined'),
  requestReminderPermission: jest.fn(async () => 'denied'),
  rescheduleReminders: jest.fn(async () => {}),
  cancelAllReminders: jest.fn(async () => {}),
  onReminderTap: jest.fn((cb: (scheduleId: string) => void) => {
    mockNotify.tap = cb;
    return () => {
      mockNotify.tap = null;
    };
  }),
}));
const notify = notifications as jest.Mocked<typeof notifications>;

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
async function mount(seed: (s: Services, repo: Repository) => Promise<string>, opts: { bridge?: boolean } = {}) {
  const out: Out = {};
  let id: string | null = null;
  const tree = () => (
    <SessionProvider client={null} deviceDb={testDeviceDb({ 'budget.id': 'b1' })}>
      <DataProvider>
        <Probe out={out}>
          {() => (
            <>
              {opts.bridge ? <ReminderBridge /> : null}
              {id ? <ScheduleEditScreen id={id} /> : null}
            </>
          )}
        </Probe>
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

beforeEach(() => {
  jest.clearAllMocks();
  mockNotify.supported = true;
});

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

  test('the Account picker only offers accounts in the schedule\'s currency', async () => {
    const { repo, id } = await mount(async (s) => {
      const sid = await gym(s);
      await s.createAccount({ name: 'Card', type: 'card', currency: 'IQD', startingBalance: 0 });
      await s.createAccount({ name: 'Dollars', type: 'cash', currency: 'USD', startingBalance: 0 });
      return sid;
    });
    await screen.findByText(next(7));
    await press('Account, Cash');
    const picker = await screen.findByTestId('account-picker');
    expect(within(picker).queryByText('Dollars')).toBeNull();
    await fireEvent.press(within(picker).getByText('Card'));
    await press('Save changes');
    await waitFor(() => expect(mockBack).toHaveBeenCalled());
    const card = (await repo.list<Account>('accounts')).find((a) => a.name === 'Card')!;
    expect((await repo.get<ScheduledTransaction>('scheduled_transactions', id))!).toMatchObject({ accountId: card.id, amount: -5_000 });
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

describe('bill reminders', () => {
  test('turning Remind me on asks for permission; denied shows "Notifications are off in Android settings"', async () => {
    await mount(gym);
    await screen.findByText(next(7));
    const toggle = screen.getByLabelText('Remind me');
    await fireEvent(toggle, 'valueChange', false);
    expect(notify.requestReminderPermission).not.toHaveBeenCalled(); // turning it off asks nothing
    expect(screen.queryByText(NOTIFICATIONS_OFF)).toBeNull();

    await fireEvent(screen.getByLabelText('Remind me'), 'valueChange', true);
    expect(await screen.findByText(NOTIFICATIONS_OFF)).toBeTruthy();
    expect(notify.requestReminderPermission).toHaveBeenCalledTimes(1);
    expect(screen.getByLabelText('Remind me')).toHaveProp('value', true); // the switch keeps its value
  });

  test('a permission refused earlier shows the warning as soon as the screen opens, without asking again', async () => {
    notify.reminderPermission.mockResolvedValue('denied');
    try {
      await mount(gym);
      expect(await screen.findByText(NOTIFICATIONS_OFF)).toBeTruthy();
      expect(screen.getByLabelText('Remind me')).toHaveProp('value', true);
      expect(notify.requestReminderPermission).not.toHaveBeenCalled();
      // Turning Remind me off hides it: there is nothing to warn about.
      await fireEvent(screen.getByLabelText('Remind me'), 'valueChange', false);
      expect(screen.queryByText(NOTIFICATIONS_OFF)).toBeNull();
    } finally {
      notify.reminderPermission.mockImplementation(async () => 'undetermined');
    }
  });

  test('a granted permission shows no warning and is not asked again', async () => {
    notify.reminderPermission.mockResolvedValue('granted');
    try {
      await mount(gym);
      await screen.findByText(next(7));
      await fireEvent(screen.getByLabelText('Remind me'), 'valueChange', false);
      await fireEvent(screen.getByLabelText('Remind me'), 'valueChange', true);
      await waitFor(() => expect(notify.reminderPermission).toHaveBeenCalledTimes(2)); // mount + ensure
      expect(notify.requestReminderPermission).not.toHaveBeenCalled();
      expect(screen.queryByText(NOTIFICATIONS_OFF)).toBeNull();
    } finally {
      notify.reminderPermission.mockImplementation(async () => 'undetermined');
    }
  });

  test('ReminderBridge reschedules when schedules change', async () => {
    const { services } = await mount(async () => 'none', { bridge: true });
    await waitFor(() => expect(notify.rescheduleReminders).toHaveBeenCalled());
    let id = '';
    await act(async () => {
      const c = await services.createAccount({ name: 'Cash', type: 'cash', currency: 'IQD', startingBalance: 0 });
      id = (
        await services.createSchedule({ accountId: c.id, amount: -400_000, name: 'Rent', rule: { freq: 'month', every: 1 }, startDate: addDays(today(), 3), remind: true })
      ).id;
    });
    await waitFor(() => {
      const plan = notify.rescheduleReminders.mock.calls.at(-1)![0];
      expect(plan.map((r) => [r.scheduleId, r.kind, r.date, r.title, r.body])).toEqual([
        [id, 'before', addDays(today(), 3), 'Rent — IQD 400,000 tomorrow', 'From Cash'],
        [id, 'day', addDays(today(), 3), 'Rent — IQD 400,000 today', 'From Cash'],
      ]);
    });
  });

  test('ReminderBridge asks once for permission when there are reminders and it was never asked (schedules from sync/web)', async () => {
    let asked = false;
    notify.reminderPermission.mockImplementation(async () => (asked ? 'denied' : 'undetermined'));
    notify.requestReminderPermission.mockImplementation(async () => {
      asked = true;
      return 'denied';
    });
    try {
      const { services } = await mount(gym, { bridge: true });
      await waitFor(() => expect(notify.requestReminderPermission).toHaveBeenCalledTimes(1));
      await waitFor(() => expect(notify.rescheduleReminders).toHaveBeenCalled());
      expect(notify.requestReminderPermission.mock.invocationCallOrder[0]).toBeLessThan(
        notify.rescheduleReminders.mock.invocationCallOrder.at(-1)!,
      );
      const before = notify.rescheduleReminders.mock.calls.length;
      await act(async () => {
        await services.createAccount({ name: 'Card', type: 'card', currency: 'IQD', startingBalance: 0 });
      });
      await waitFor(() => expect(notify.rescheduleReminders.mock.calls.length).toBeGreaterThan(before));
      expect(notify.requestReminderPermission).toHaveBeenCalledTimes(1); // refused: never asked again
    } finally {
      notify.reminderPermission.mockImplementation(async () => 'undetermined');
      notify.requestReminderPermission.mockImplementation(async () => 'denied');
    }
  });

  test('ReminderBridge does not ask for permission when there is nothing to remind', async () => {
    await mount(async () => 'none', { bridge: true });
    await waitFor(() => expect(notify.rescheduleReminders).toHaveBeenCalledWith([]));
    expect(notify.requestReminderPermission).not.toHaveBeenCalled();
  });

  test('a notification tap opens /schedule/<id>', async () => {
    await mount(async () => 'none', { bridge: true });
    await waitFor(() => expect(mockNotify.tap).not.toBeNull());
    await act(async () => mockNotify.tap!('s1'));
    expect(mockPush).toHaveBeenCalledWith('/schedule/s1');
  });

  test('with notificationsSupported false (web) Remind me is hidden and nothing is scheduled', async () => {
    mockNotify.supported = false;
    const { services } = await mount(gym, { bridge: true });
    await screen.findByText(next(7));
    expect(screen.getByRole('button', { name: 'Repeat, Every week' })).toBeTruthy();
    expect(screen.queryByLabelText('Remind me')).toBeNull();
    await act(async () => {
      await services.createAccount({ name: 'Card', type: 'card', currency: 'IQD', startingBalance: 0 });
    });
    expect(notify.rescheduleReminders).not.toHaveBeenCalled();
    expect(notify.onReminderTap).not.toHaveBeenCalled();
    expect(notify.reminderPermission).not.toHaveBeenCalled();
  });
});
