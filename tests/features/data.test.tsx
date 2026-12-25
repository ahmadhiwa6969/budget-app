import React from 'react';
import { AppState, Platform, Text } from 'react-native';
import { act, fireEvent, render, screen, waitFor } from '@testing-library/react-native';
import { fakeSupabase, testDeviceDb } from '../support/sessionFakes';

jest.mock('../../src/platform/fx', () => ({ fetchLiveRates: jest.fn(async () => ({})) }));

/** The phone's queue of captured messages. */
const mockPhone = { queue: [] as any[], reads: 0, onRead: () => {}, onStatus: jest.fn(async () => ({})) };
jest.mock('../../src/platform/notificationCapture', () => ({
  captureAvailable: true,
  readCaptureQueue: async () => {
    mockPhone.reads++;
    mockPhone.onRead();
    return mockPhone.queue;
  },
  ackCaptureQueue: async () => {
    mockPhone.queue = [];
  },
  clearNativeCapture: async () => {},
  captureStatus: () => mockPhone.onStatus(),
}));

/** A sync engine the test drives: `emit` reports a status (and, for a success, a lastSyncedAt). */
const mockEngine: {
  listeners: Set<(s: string) => void>;
  status: string;
  lastSyncedAt: string | null;
  emit(status: string, lastSyncedAt?: string): void;
} = {
  listeners: new Set<(s: string) => void>(),
  status: 'idle',
  lastSyncedAt: null as string | null,
  emit(status: string, lastSyncedAt?: string): void {
    mockEngine.status = status;
    if (lastSyncedAt !== undefined) mockEngine.lastSyncedAt = lastSyncedAt;
    for (const cb of [...mockEngine.listeners]) cb(status);
  },
};
jest.mock('../../src/data/sync/syncEngine', () => {
  const actual = jest.requireActual('../../src/data/sync/syncEngine');
  return {
    ...actual,
    createSyncEngine: () => ({
      syncNow: async () => ({ status: mockEngine.status, pushed: 0, pulled: 0 }),
      start: () => {},
      stop: () => {},
      status$: {
        subscribe(cb: (s: string) => void) {
          mockEngine.listeners.add(cb);
          cb(mockEngine.status);
          return () => mockEngine.listeners.delete(cb);
        },
      },
      get status() {
        return mockEngine.status;
      },
      lastError: null,
      get lastSyncedAt() {
        return mockEngine.lastSyncedAt;
      },
    }),
  };
});

import { fetchLiveRates } from '../../src/platform/fx';
import {
  BUDGET_TABLES,
  DataProvider,
  defaultRepoFactory,
  type RepoFactory,
  useBudget,
  useCheckCaptures,
  useDataReady,
  useDataStatus,
  useRepo,
  useRestoreDeps,
  useServices,
} from '../../src/features/data';
import { captureStore } from '../../src/data/captureStore';
import { createMemoryRepository } from '../../src/data/memoryRepository';
import type { Repository } from '../../src/data/repository';
import { drainCaptures } from '../../src/features/capture/drain';
import { prepareRestore, type RestoreDeps } from '../../src/features/restore/restore';
import { exportJson } from '../../src/platform/export';
import { memoryFolder } from '../support/copyFolder';
import { SessionProvider } from '../../src/features/session';
import { today } from '../../src/data/serviceUtils';
import { createServices, type Services } from '../../src/data/services';
import { createSqliteRepository } from '../../src/data/sqliteRepository';
import { shiftDays } from '../../src/domain/schedule';
import type { Account, Category, ScheduledTransaction, Transaction } from '../../src/domain/types';

const MONTH = today().slice(0, 7);

function Rta() {
  const view = useBudget(MONTH);
  return <Text testID="rta">{view ? String(view.readyToAssign) : 'loading'}</Text>;
}

type Out = { services?: Services; repo?: Repository };
function Probe({ out }: { out: Out }) {
  const ready = useDataReady();
  return ready ? <Inner out={out} /> : <Text>waiting</Text>;
}
function Inner({ out }: { out: Out }) {
  out.services = useServices();
  out.repo = useRepo();
  return <Rta />;
}

/** Local-only mode (no Supabase client): user 'local', budget from the budget.id setting. */
async function mountLocal() {
  const out: Out = {};
  await render(
    <SessionProvider client={null} deviceDb={testDeviceDb({ 'budget.id': 'b1' })}>
      <DataProvider>
        <Probe out={out} />
      </DataProvider>
    </SessionProvider>,
  );
  await waitFor(() => expect(screen.getByTestId('rta')).toHaveTextContent('0'));
  await act(async () => {
    await out.services!.seedBudget('Home', []);
  });
  return out as Required<Out>;
}

describe('data providers', () => {
  test('getRate throws a clear error when there is no rate, and picks up a new one', async () => {
    const { services, repo } = await mountLocal();
    const usd = { name: 'Dollars', type: 'cash' as const, currency: 'USD' as const, startingBalance: 10_000 };
    await expect(services.createAccount(usd)).rejects.toThrow(
      'No exchange rate for USD. Set one in Settings → Rates.',
    );
    await act(() => services.setManualRate('USD', 1_310_000));
    // The provider reloads rates on the write's change event; its read is queued on the db ahead
    // of this one, so once this read returns the new rate is in place.
    await act(async () => {
      await repo.list('rates');
    });
    let account: unknown;
    await act(async () => {
      account = await services.createAccount(usd);
    });
    expect(account).toMatchObject({ currency: 'USD' });
  });

  test('refreshes live rates once, after the budget is seeded', async () => {
    (fetchLiveRates as jest.Mock).mockClear();
    await mountLocal();
    await waitFor(() => expect(fetchLiveRates).toHaveBeenCalledTimes(1));
  });

  test('useBudget recomputes after a repo write', async () => {
    const { services } = await mountLocal();
    expect(screen.getByTestId('rta')).toHaveTextContent('0');
    await act(async () => {
      await services.createAccount({ name: 'Cash', type: 'cash', currency: 'IQD', startingBalance: 350_000 });
    });
    await waitFor(() => expect(screen.getByTestId('rta')).toHaveTextContent('350000'));
  });

  test('useBudget reloads after a schedule write', async () => {
    const reads = { accounts: 0 };
    const counting: RepoFactory = (ctx) => {
      const repo = defaultRepoFactory(ctx);
      return {
        ...repo,
        async list(table: any, where?: any) {
          if (table === 'accounts') reads.accounts++;
          return repo.list(table, where);
        },
      } as Repository;
    };
    const out: Out = {};
    await render(
      <SessionProvider client={null} deviceDb={testDeviceDb({ 'budget.id': 'b1' })}>
        <DataProvider repoFactory={counting}>
          <Probe out={out} />
        </DataProvider>
      </SessionProvider>,
    );
    await waitFor(() => expect(screen.getByTestId('rta')).toHaveTextContent('0'));
    let accountId = '';
    await act(async () => {
      await out.services!.seedBudget('Home', []);
      accountId = (await out.services!.createAccount({ name: 'Cash', type: 'cash', currency: 'IQD', startingBalance: 0 })).id;
    });
    await waitFor(() => expect(screen.getByTestId('rta')).toHaveTextContent('0'));
    // Let any reload queued by the writes above settle before counting.
    await act(async () => {
      await out.repo!.list('rates');
    });
    const before = reads.accounts;
    await act(async () => {
      await out.repo!.upsert('scheduled_transactions', {
        accountId, transferAccountId: null, categoryId: null, payeeId: null, name: 'Rent', amount: -1,
        rule: { freq: 'month', every: 1 }, anchorDay: 1, startDate: '2027-01-01', endDate: null, maxCount: null,
        enteredCount: 0, nextDate: '2027-01-01', remind: false,
      } as any);
    });
    await waitFor(() => expect(reads.accounts).toBeGreaterThan(before));
    expect(BUDGET_TABLES).toContain('scheduled_transactions');
  });

  /** Wraps the real repository so a test can make list() fail for one table. */
  function failingList(fail: { table: string | null }): RepoFactory {
    return (ctx) => {
      const repo = defaultRepoFactory(ctx);
      return {
        ...repo,
        async list(table: any, where?: any) {
          if (table === fail.table) throw new Error(`cannot read ${table}`);
          return repo.list(table, where);
        },
      } as Repository;
    };
  }

  function StatusProbe() {
    const s = useDataStatus();
    if (s.error) return <Text onPress={s.retry}>{`error: ${s.error}`}</Text>;
    return <Text>{s.ready ? 'data-ready' : 'data-loading'}</Text>;
  }

  test('a failed rates load surfaces an error instead of services, and retry loads again', async () => {
    const fail = { table: 'rates' as string | null };
    await render(
      <SessionProvider client={null} deviceDb={testDeviceDb({ 'budget.id': 'b1' })}>
        <DataProvider repoFactory={failingList(fail)}>
          <StatusProbe />
        </DataProvider>
      </SessionProvider>,
    );
    expect(await screen.findByText('error: cannot read rates')).toBeTruthy();
    fail.table = null;
    await act(async () => screen.getByText('error: cannot read rates').props.onPress());
    expect(await screen.findByText('data-ready')).toBeTruthy();
  });

  test('useBudget keeps what it read last when reading it again fails, also for another month', async () => {
    const warn = jest.spyOn(console, 'warn').mockImplementation(() => {});
    const fail = { table: null as string | null };
    const out: Out = {};
    function Months() {
      const [month, setMonth] = React.useState(MONTH);
      out.services = useServices();
      const view = useBudget(month);
      return <Text testID="month" onPress={() => setMonth('2030-01')}>{view ? `${view.month} ${view.readyToAssign}` : 'loading'}</Text>;
    }
    const Ready = () => (useDataReady() ? <Months /> : null);
    await render(
      <SessionProvider client={null} deviceDb={testDeviceDb({ 'budget.id': 'b1' })}>
        <DataProvider repoFactory={failingList(fail)}>
          <Ready />
        </DataProvider>
      </SessionProvider>,
    );
    await waitFor(() => expect(screen.getByTestId('month')).toHaveTextContent(`${MONTH} 0`));
    await act(async () => void (await out.services!.seedBudget('Home', [])));
    fail.table = 'assignments';
    await act(async () => void (await out.services!.createAccount({ name: 'Cash', type: 'cash', currency: 'IQD', startingBalance: 5000 })));
    await act(async () => void (await new Promise((r) => setTimeout(r, 20))));
    expect(screen.getByTestId('month')).toHaveTextContent(`${MONTH} 0`);
    await fireEvent.press(screen.getByTestId('month'));
    await waitFor(() => expect(screen.getByTestId('month')).toHaveTextContent('2030-01 0'));
    fail.table = null;
    await act(async () => void (await out.services!.createAccount({ name: 'Bank', type: 'cash', currency: 'IQD', startingBalance: 1000 })));
    await waitFor(() => expect(screen.getByTestId('month')).toHaveTextContent('2030-01 6000'));
    warn.mockRestore();
  });

  test('useBudget throws its load error to the nearest error boundary', async () => {
    const errors = jest.spyOn(console, 'error').mockImplementation(() => {}); // React logs caught errors
    class Boundary extends React.Component<{ children: React.ReactNode }, { error: Error | null }> {
      state = { error: null as Error | null };
      static getDerivedStateFromError(error: Error) {
        return { error };
      }
      render() {
        return this.state.error ? <Text>{`boundary: ${this.state.error.message}`}</Text> : this.props.children;
      }
    }
    await render(
      <SessionProvider client={null} deviceDb={testDeviceDb({ 'budget.id': 'b1' })}>
        <DataProvider repoFactory={failingList({ table: 'assignments' })}>
          <Boundary>
            <Probe out={{}} />
          </Boundary>
        </DataProvider>
      </SessionProvider>,
    );
    expect(await screen.findByText('boundary: cannot read assignments')).toBeTruthy();
    errors.mockRestore();
  });
});

describe('final review fixes: refresh paths', () => {
  /** Captures AppState 'change' listeners and setInterval callbacks registered while mounting. */
  function capture() {
    const appState: ((s: string) => void)[] = [];
    const intervals: { ms: number; fn: () => void }[] = [];
    const spyApp = jest.spyOn(AppState, 'addEventListener').mockImplementation((_t: any, cb: any) => {
      appState.push(cb);
      return { remove: () => appState.splice(appState.indexOf(cb), 1) } as any;
    });
    const realSetInterval = global.setInterval;
    const spyInt = jest.spyOn(global, 'setInterval').mockImplementation(((fn: () => void, ms: number) => {
      intervals.push({ ms, fn });
      return realSetInterval(() => {}, 1e9);
    }) as any);
    return {
      foreground: () => act(async () => appState.forEach((cb) => cb('active'))),
      tick: (ms: number) => act(async () => intervals.filter((i) => i.ms === ms).forEach((i) => i.fn())),
      restore: () => {
        spyApp.mockRestore();
        spyInt.mockRestore();
      },
    };
  }

  test('I2: rates refresh (and revalue) again on foreground and hourly, not only once per load', async () => {
    const c = capture();
    try {
      (fetchLiveRates as jest.Mock).mockClear();
      await mountLocal();
      await waitFor(() => expect(fetchLiveRates).toHaveBeenCalledTimes(1));
      await c.foreground();
      await waitFor(() => expect(fetchLiveRates).toHaveBeenCalledTimes(2));
      await c.tick(3_600_000);
      await waitFor(() => expect(fetchLiveRates).toHaveBeenCalledTimes(3));
    } finally {
      c.restore();
    }
  });

  test('I1: a repository with refresh() is re-read on foreground and every 60 s while visible', async () => {
    const c = capture();
    const refresh = jest.fn();
    const factory: RepoFactory = (ctx) => ({ ...defaultRepoFactory(ctx), refresh });
    try {
      await render(
        <SessionProvider client={null} deviceDb={testDeviceDb({ 'budget.id': 'b1' })}>
          <DataProvider repoFactory={factory}>
            <Probe out={{}} />
          </DataProvider>
        </SessionProvider>,
      );
      await screen.findByTestId('rta');
      expect(refresh).not.toHaveBeenCalled();
      await c.foreground();
      expect(refresh).toHaveBeenCalledTimes(1);
      await c.tick(60_000);
      expect(refresh).toHaveBeenCalledTimes(2);
    } finally {
      c.restore();
    }
  });

  test('I6: loading a half-seeded budget (Ready to Assign but no Bank fees / Rate change) repairs it', async () => {
    const out: Out = {};
    const halfSeeded = async (db: any) => {
      const repo = createSqliteRepository(db, 'b1');
      await createServices(repo, () => 1000).seedBudget('Home', []);
      for (const c of await repo.list<Category>('categories'))
        if (c.systemKey === 'bank_fees' || c.systemKey === 'fx_rate_change') await repo.softDelete('categories', c.id);
    };
    await render(
      <SessionProvider client={null} deviceDb={testDeviceDb({ 'budget.id': 'b1' }, halfSeeded)}>
        <DataProvider>
          <Probe out={out} />
        </DataProvider>
      </SessionProvider>,
    );
    await screen.findByTestId('rta');
    await waitFor(async () => {
      const keys = (await out.repo!.list<Category>('categories')).map((c) => c.systemKey).filter(Boolean).sort();
      expect(keys).toEqual(['bank_fees', 'fx_rate_change', 'rta']);
    });
  });

  describe('I1: category look backfill vs sync', () => {
    /** Device data seeded with every category's look cleared (as synced by a build before looks). */
    const lookless = async (db: any) => {
      const repo = createSqliteRepository(db, 'b1');
      await createServices(repo, () => 1000).seedBudget('Home', ['Groceries']);
      for (const c of await repo.list<Category>('categories')) await repo.upsert<Category>('categories', { ...c, icon: null, color: null });
    };
    const missing = async (repo: Repository) =>
      (await repo.list<Category>('categories')).filter((c) => !c.icon || !c.color).length;
    /** Let the load chain (repair, then backfill) settle. */
    const settle = () => act(async () => new Promise((r) => setTimeout(r, 50)));

    test('without sync, the backfill runs on load', async () => {
      const out: Out = {};
      await render(
        <SessionProvider client={null} deviceDb={testDeviceDb({ 'budget.id': 'b1' }, lookless)}>
          <DataProvider>
            <Probe out={out} />
          </DataProvider>
        </SessionProvider>,
      );
      await screen.findByTestId('rta');
      await waitFor(async () => expect(await missing(out.repo!)).toBe(0));
    });

    test('a sync-enabled device does not backfill on load, only after the first successful sync', async () => {
      mockEngine.listeners.clear();
      mockEngine.status = 'idle';
      mockEngine.lastSyncedAt = null;
      const out: Out = {};
      const client = fakeSupabase({ user: { id: 'u1', email: 'a@example.com' } });
      await render(
        <SessionProvider client={client as any} deviceDb={testDeviceDb({ 'budget.id': 'b1', 'auth.userId': 'u1' }, lookless)}>
          <DataProvider>
            <Probe out={out} />
          </DataProvider>
        </SessionProvider>,
      );
      await screen.findByTestId('rta');
      await settle();
      const before = await missing(out.repo!);
      expect(before).toBeGreaterThan(0); // not on load

      await act(async () => mockEngine.emit('syncing'));
      await act(async () => mockEngine.emit('offline'));
      await settle();
      expect(await missing(out.repo!)).toBe(before); // a failed run does not count

      await act(async () => mockEngine.emit('syncing'));
      await act(async () => mockEngine.emit('idle', new Date().toISOString()));
      await waitFor(async () => expect(await missing(out.repo!)).toBe(0));
    });
  });
});

describe('auto-enter of due scheduled transactions', () => {
  const YESTERDAY = shiftDays(today(), -1);
  /** A schedule written straight to the store (as sync would), due since `date`. */
  const dueSchedule = (repo: Repository, accountId: string, name: string, date = YESTERDAY) =>
    repo.upsert<ScheduledTransaction>('scheduled_transactions', {
      accountId, transferAccountId: null, categoryId: null, payeeId: null, name, amount: -7_000,
      rule: { freq: 'month', every: 1 }, anchorDay: Number(date.slice(8, 10)), startDate: date, endDate: null,
      maxCount: null, enteredCount: 0, nextDate: date, remind: false,
    } as any);
  /** Device data: a seeded budget, a Cash account and a monthly Gym schedule due yesterday. */
  const withDueSchedule = async (db: any) => {
    const repo = createSqliteRepository(db, 'b1');
    const services = createServices(repo, () => 1000);
    await services.seedBudget('Home', []);
    const cash = await services.createAccount({ name: 'Cash', type: 'cash', currency: 'IQD', startingBalance: 0 });
    await dueSchedule(repo, cash.id, 'Gym');
  };
  const scheduled = async (repo: Repository) =>
    (await repo.list<Transaction>('transactions')).filter((t) => t.scheduleId !== null);
  const settle = () => act(async () => new Promise((r) => setTimeout(r, 50)));

  test('auto-enters due occurrences when the data loads (unsynced device)', async () => {
    const out: Out = {};
    await render(
      <SessionProvider client={null} deviceDb={testDeviceDb({ 'budget.id': 'b1' }, withDueSchedule)}>
        <DataProvider>
          <Probe out={out} />
        </DataProvider>
      </SessionProvider>,
    );
    await screen.findByTestId('rta');
    await waitFor(async () => {
      const rows = await scheduled(out.repo!);
      expect(rows).toHaveLength(1);
      expect(rows[0]).toMatchObject({ name: 'Gym', date: YESTERDAY, amount: -7_000, approved: false });
    });
  });

  test('synced device waits for the first sync run to end', async () => {
    mockEngine.listeners.clear();
    mockEngine.status = 'idle';
    mockEngine.lastSyncedAt = null;
    const out: Out = {};
    const client = fakeSupabase({ user: { id: 'u1', email: 'a@example.com' } });
    await render(
      <SessionProvider client={client as any} deviceDb={testDeviceDb({ 'budget.id': 'b1', 'auth.userId': 'u1' }, withDueSchedule)}>
        <DataProvider>
          <Probe out={out} />
        </DataProvider>
      </SessionProvider>,
    );
    await screen.findByTestId('rta');
    await settle();
    expect(await scheduled(out.repo!)).toHaveLength(0); // not on load
    await act(async () => mockEngine.emit('syncing'));
    await settle();
    expect(await scheduled(out.repo!)).toHaveLength(0); // not while the run is in flight
    await act(async () => mockEngine.emit('offline'));
    await waitFor(async () => expect(await scheduled(out.repo!)).toHaveLength(1));
  });

  describe('synced device, back in the foreground', () => {
    /** Captures AppState listeners, and the 10 s resume bound (other timers run for real). */
    function captureResume() {
      const appState: ((s: string) => void)[] = [];
      const bounds: (() => void)[] = [];
      const spyApp = jest.spyOn(AppState, 'addEventListener').mockImplementation((_t: any, cb: any) => {
        appState.push(cb);
        return { remove: () => appState.splice(appState.indexOf(cb), 1) } as any;
      });
      // A plain wrapper, not a jest mock: Testing Library treats a mocked setTimeout as fake timers.
      const realSetTimeout = global.setTimeout;
      global.setTimeout = ((fn: () => void, ms?: number, ...rest: any[]) => {
        if (ms !== 10_000) return realSetTimeout(fn, ms, ...rest);
        bounds.push(fn);
        return realSetTimeout(() => {}, 1e9);
      }) as any;
      return {
        foreground: () => act(async () => appState.forEach((cb) => cb('active'))),
        expireBound: () => act(async () => bounds.splice(0).forEach((fn) => fn())),
        restore: () => {
          spyApp.mockRestore();
          global.setTimeout = realSetTimeout;
        },
      };
    }

    /** Mounts synced, lets the first run end (Gym entered), then adds Rent due today from "another device". */
    async function mountSyncedPastFirstRun() {
      mockEngine.listeners.clear();
      mockEngine.status = 'idle';
      mockEngine.lastSyncedAt = null;
      const out: Out = {};
      const client = fakeSupabase({ user: { id: 'u1', email: 'a@example.com' } });
      await render(
        <SessionProvider client={client as any} deviceDb={testDeviceDb({ 'budget.id': 'b1', 'auth.userId': 'u1' }, withDueSchedule)}>
          <DataProvider>
            <Probe out={out} />
          </DataProvider>
        </SessionProvider>,
      );
      await screen.findByTestId('rta');
      await act(async () => mockEngine.emit('syncing'));
      await act(async () => mockEngine.emit('idle', new Date().toISOString()));
      await waitFor(async () => expect(await scheduled(out.repo!)).toHaveLength(1));
      const [cash] = await out.repo!.list<Account>('accounts');
      await act(async () => void (await dueSchedule(out.repo!, cash.id, 'Rent', today())));
      return out as Required<Out>;
    }

    test('waits for the sync run the resume starts to end', async () => {
      const c = captureResume();
      try {
        const out = await mountSyncedPastFirstRun();
        await c.foreground();
        await settle();
        expect(await scheduled(out.repo)).toHaveLength(1); // not before the pull
        await act(async () => mockEngine.emit('syncing'));
        await settle();
        expect(await scheduled(out.repo)).toHaveLength(1); // not while it runs
        await act(async () => mockEngine.emit('idle', new Date().toISOString()));
        await waitFor(async () => expect((await scheduled(out.repo)).map((r) => r.name).sort()).toEqual(['Gym', 'Rent']));
      } finally {
        c.restore();
      }
    });

    test('runs anyway when no sync run starts within the bound', async () => {
      const c = captureResume();
      try {
        const out = await mountSyncedPastFirstRun();
        await c.foreground();
        await settle();
        expect(await scheduled(out.repo)).toHaveLength(1);
        await c.expireBound();
        await waitFor(async () => expect((await scheduled(out.repo)).map((r) => r.name).sort()).toEqual(['Gym', 'Rent']));
      } finally {
        c.restore();
      }
    });
  });

  test('foreground resume runs it again', async () => {
    const appState: ((s: string) => void)[] = [];
    const spy = jest.spyOn(AppState, 'addEventListener').mockImplementation((_t: any, cb: any) => {
      appState.push(cb);
      return { remove: () => appState.splice(appState.indexOf(cb), 1) } as any;
    });
    try {
      const out: Out = {};
      await render(
        <SessionProvider client={null} deviceDb={testDeviceDb({ 'budget.id': 'b1' }, withDueSchedule)}>
          <DataProvider>
            <Probe out={out} />
          </DataProvider>
        </SessionProvider>,
      );
      await screen.findByTestId('rta');
      await waitFor(async () => expect(await scheduled(out.repo!)).toHaveLength(1));
      // Another device's schedule arrives, due today; nothing enters it until the app comes back.
      const [cash] = await out.repo!.list<Account>('accounts');
      await act(async () => void (await dueSchedule(out.repo!, cash.id, 'Rent', today())));
      await settle();
      expect(await scheduled(out.repo!)).toHaveLength(1);
      await act(async () => appState.forEach((cb) => cb('active')));
      await waitFor(async () => {
        const rows = await scheduled(out.repo!);
        expect(rows.map((r) => r.name).sort()).toEqual(['Gym', 'Rent']);
      });
    } finally {
      spy.mockRestore();
    }
  });
});

describe('captured payments', () => {
  const settle = () => act(async () => new Promise((r) => setTimeout(r, 50)));
  /** An invented message of 7,000, like the Gym schedule due today: it asks as already entered only if that ran first. */
  const post = () => mockPhone.queue.push({ seq: 1, pkg: 'test.pay', key: `k${mockPhone.reads}`, when: Date.now(), postedAt: Date.now(), text: 'Invented 7,000 IQD' });
  const prepare = async (db: any) => {
    const repo = createSqliteRepository(db, 'b1');
    const services = createServices(repo, () => 1000);
    await services.seedBudget('Home', []);
    const card = await services.createAccount({ name: 'Card', type: 'card', currency: 'IQD', startingBalance: 0 });
    await repo.upsert<ScheduledTransaction>('scheduled_transactions', {
      accountId: card.id, transferAccountId: null, categoryId: null, payeeId: null, name: 'Gym', amount: -7_000,
      rule: { freq: 'month', every: 1 }, anchorDay: Number(today().slice(8, 10)), startDate: today(), endDate: null,
      maxCount: null, enteredCount: 0, nextDate: today(), remind: false,
    } as any);
    await captureStore(db).saveApps([{ pkg: 'test.pay', label: 'Test Pay', iqdAccountId: card.id, usdAccountId: null }]);
    await captureStore(db).saveRule({
      id: 'r1', pkg: 'test.pay', shape: 'invented {IQD}', action: 'spent', amountIndex: 0, currency: 'IQD', reading: 'plain', payeeId: null, otherAccountId: null,
    });
  };
  /** The function that Plan and Captured call when they get focus. */
  let onFocus = () => {};
  let restoreDeps: RestoreDeps | null = null;
  const Focus = () => {
    onFocus = useCheckCaptures();
    restoreDeps = useRestoreDeps();
    return null;
  };
  const items = async (device: ReturnType<typeof testDeviceDb>) => (await captureStore(device.opened[0]).items()).map((i) => [i.status, i.reason]);
  const mount = (client: any, device: any, repoFactory?: RepoFactory) =>
    render(
      <SessionProvider client={client} deviceDb={device}>
        <DataProvider repoFactory={repoFactory}>
          <Probe out={{}} />
          <Focus />
        </DataProvider>
      </SessionProvider>,
    );
  beforeEach(() => {
    Object.assign(mockPhone, { queue: [], reads: 0, onRead: () => {}, onStatus: jest.fn(async () => ({})) });
    mockEngine.listeners.clear();
    mockEngine.status = 'idle';
    mockEngine.lastSyncedAt = null;
    post();
  });

  test('are processed after the due schedules, on load and on every return to the app', async () => {
    const appState: ((s: string) => void)[] = [];
    const spy = jest.spyOn(AppState, 'addEventListener').mockImplementation((_t: any, cb: any) => {
      appState.push(cb);
      return { remove: () => appState.splice(appState.indexOf(cb), 1) } as any;
    });
    try {
      const device = testDeviceDb({ 'budget.id': 'b1' }, prepare);
      let scheduledFirst = -1;
      mockPhone.onRead = () => {
        scheduledFirst = device.opened[0].$client.prepare('select count(*) n from transactions where schedule_id is not null').get().n;
      };
      await mount(null, device);
      await screen.findByTestId('rta');
      await waitFor(async () => expect(await items(device)).toEqual([['check', 'already_entered']]));
      expect(scheduledFirst).toBe(1);
      expect(mockPhone.reads).toBe(1);
      post();
      await settle();
      expect(mockPhone.reads).toBe(1);
      await act(async () => appState.forEach((cb) => cb('active')));
      await waitFor(async () => expect(await items(device)).toHaveLength(2));
    } finally {
      spy.mockRestore();
    }
  });

  test('that failed without an exchange rate are decided again when one is set', async () => {
    mockPhone.queue = [];
    const device = testDeviceDb({ 'budget.id': 'b1' }, async (db) => {
      await prepare(db);
      const store = captureStore(db);
      const usd = await createServices(createSqliteRepository(db, 'b1'), () => 1_000_000).createAccount({ name: 'Dollars', type: 'cash', currency: 'USD', startingBalance: 0 });
      await store.saveApps([{ pkg: 'test.pay', label: 'Test Pay', iqdAccountId: null, usdAccountId: usd.id }]);
      await store.saveRule({
        id: 'r2', pkg: 'test.pay', shape: 'invented {USD}', action: 'spent', amountIndex: 0, currency: 'USD', reading: 'plain', payeeId: null, otherAccountId: null,
      });
    });
    mockPhone.queue.push({ seq: 1, pkg: 'test.pay', key: 'usd', when: Date.now(), postedAt: Date.now(), text: 'Invented 12.50 USD' });
    let repo: any;
    await mount(null, device, (ctx) => (repo = defaultRepoFactory(ctx)));
    await screen.findByTestId('rta');
    await waitFor(async () => expect(await items(device)).toEqual([['check', 'failed']]));
    await act(() => createServices(repo, () => 1000).setManualRate('USD', 1_310_000));
    await waitFor(async () => expect(await items(device)).toEqual([['entered', null]]));
  });

  test('wait for the first sync run on a synced device; before it, a drain only stores', async () => {
    const device = testDeviceDb({ 'budget.id': 'b1', 'auth.userId': 'u1' }, prepare);
    const targets: any = {};
    await mount(fakeSupabase({ user: { id: 'u1', email: 'a@example.com' } }), device, (ctx) => (targets.repo = defaultRepoFactory(ctx)));
    await screen.findByTestId('rta');
    await settle();
    expect(mockPhone.reads).toBe(0);
    await act(() => drainCaptures({ repo: targets.repo, services: createServices(targets.repo, () => 1000), db: device.opened[0], budgetId: 'b1' }));
    expect(await items(device)).toEqual([['waiting', null]]);
    await act(async () => mockEngine.emit('syncing'));
    await settle();
    expect(await items(device)).toEqual([['waiting', null]]);
    await act(async () => mockEngine.emit('idle', new Date().toISOString()));
    await waitFor(async () => expect(await items(device)).toEqual([['check', 'already_entered']]));
  });

  test('are read when a screen that shows them gets focus, after the due schedules', async () => {
    const device = testDeviceDb({ 'budget.id': 'b1' }, prepare);
    await mount(null, device);
    await screen.findByTestId('rta');
    await waitFor(async () => expect(await items(device)).toHaveLength(1));
    post();
    // Calls close together share a run.
    await act(async () => [1, 2, 3, 4, 5].forEach(() => onFocus()));
    await waitFor(async () => expect(await items(device)).toHaveLength(2));
    await settle();
    expect(mockPhone.reads).toBeLessThanOrEqual(3);
  });

  test('are read after each sync run; before the first one, focus only stores them', async () => {
    const device = testDeviceDb({ 'budget.id': 'b1', 'auth.userId': 'u1' }, prepare);
    await mount(fakeSupabase({ user: { id: 'u1', email: 'a@example.com' } }), device);
    await screen.findByTestId('rta');
    await settle();
    await act(async () => onFocus());
    await waitFor(async () => expect(await items(device)).toEqual([['waiting', null]]));
    const sync = async () => {
      await act(async () => mockEngine.emit('syncing'));
      await settle();
      await act(async () => mockEngine.emit('idle', new Date().toISOString()));
      await settle();
    };
    await sync();
    expect(await items(device)).toEqual([['check', 'already_entered']]);
    const { reads } = mockPhone;
    post();
    await settle();
    expect(mockPhone.reads).toBe(reads);
    await sync();
    expect(await items(device)).toHaveLength(2);
    expect(mockPhone.reads).toBe(reads + 1);
  });

  describe('the listener', () => {
    const local = (prep?: (db: any) => Promise<void>) => testDeviceDb({ 'budget.id': 'b1' }, prep);
    const resume = async (run: (foreground: () => Promise<void>) => Promise<void>) => {
      const appState: ((s: string) => void)[] = [];
      const spy = jest.spyOn(AppState, 'addEventListener').mockImplementation((_t: any, cb: any) => {
        appState.push(cb);
        return { remove: () => appState.splice(appState.indexOf(cb), 1) } as any;
      });
      try {
        await run(async () => void (await act(async () => appState.forEach((cb) => cb('active')))));
      } finally {
        spy.mockRestore();
      }
    };

    test('is reconnected on load and on every return, when the budget has chosen apps', () =>
      resume(async (foreground) => {
        await mount(null, local(prepare));
        await screen.findByTestId('rta');
        await waitFor(() => expect(mockPhone.onStatus).toHaveBeenCalledTimes(1));
        await foreground();
        await waitFor(() => expect(mockPhone.onStatus).toHaveBeenCalledTimes(2));
      }));

    test('is left alone for a budget without chosen apps', () =>
      resume(async (foreground) => {
        await mount(null, local());
        await screen.findByTestId('rta');
        await foreground();
        await settle();
        expect(mockPhone.onStatus).not.toHaveBeenCalled();
      }));

    test('never delays opening or fails it', async () => {
      const warn = jest.spyOn(console, 'warn').mockImplementation(() => {});
      mockPhone.onStatus.mockReturnValue(new Promise<never>(() => {}));
      const device = local(prepare);
      const first = await mount(null, device);
      await screen.findByTestId('rta');
      await waitFor(async () => expect(await items(device)).toHaveLength(1));
      await first.unmount();
      mockPhone.onStatus.mockReset().mockRejectedValue(new Error('no answer'));
      await mount(null, local(prepare));
      await screen.findByTestId('rta');
      await waitFor(() => expect(mockPhone.onStatus).toHaveBeenCalled());
      await settle();
      expect(warn).not.toHaveBeenCalled();
      warn.mockRestore();
    });
  });

  describe('a restore', () => {
    test('has the rates, the due schedules and the captured payments finished when settle ends', async () => {
      const device = testDeviceDb({ 'budget.id': 'b1' }, prepare);
      let repo!: Repository;
      await mount(null, device, (ctx) => (repo = defaultRepoFactory(ctx)));
      await screen.findByTestId('rta');
      await waitFor(async () => expect(await items(device)).toHaveLength(1));
      await settle();
      post();
      let answer = (_: object) => {};
      jest.mocked(fetchLiveRates).mockImplementationOnce(() => new Promise((r) => (answer = r as never)));
      jest.spyOn(Date, 'now').mockReturnValue(Date.now() + 2 * 3_600_000);
      try {
        let done = false;
        const settling = restoreDeps!.settle().then(() => (done = true));
        await settle();
        expect(done).toBe(false);
        await act(async () => answer({ USD: 1_310_000 }));
        await act(async () => void (await settling));
        const at = await items(device);
        expect(at).toHaveLength(2);
        expect(at.every(([status]) => status !== 'waiting')).toBe(true);
        const before = await repo.list('transactions');
        await settle();
        expect(await repo.list('transactions')).toEqual(before);
      } finally {
        jest.mocked(Date.now).mockRestore();
      }
    });

    test('goes on without the rates when their server does not answer', async () => {
      const device = testDeviceDb({ 'budget.id': 'b1' }, prepare);
      await mount(null, device);
      await screen.findByTestId('rta');
      await waitFor(async () => expect(await items(device)).toHaveLength(1));
      await settle();
      post();
      jest.mocked(fetchLiveRates).mockImplementationOnce(() => new Promise(() => {}));
      jest.spyOn(Date, 'now').mockReturnValue(Date.now() + 2 * 3_600_000);
      const realSetTimeout = global.setTimeout;
      let isBounded = false;
      global.setTimeout = ((fn: () => void, ms?: number, ...rest: any[]) => {
        if (ms !== 8_000) return realSetTimeout(fn, ms, ...rest);
        isBounded = true;
        return realSetTimeout(fn, 20);
      }) as any;
      try {
        let done = false;
        void restoreDeps!.settle().then(() => (done = true));
        await act(async () => new Promise((r) => realSetTimeout(r, 200)));
        expect([isBounded, done]).toEqual([true, true]);
        expect(await items(device)).toHaveLength(2);
      } finally {
        global.setTimeout = realSetTimeout;
        jest.mocked(Date.now).mockRestore();
      }
    });

    test('shows at once in the app', async () => {
      const device = testDeviceDb({ 'budget.id': '01900000-0000-7000-8000-0000000000a1' }, async (db) => {
        const services = createServices(createSqliteRepository(db, '01900000-0000-7000-8000-0000000000a1'), () => 1000);
        await services.seedBudget('Home', []);
      });
      let repo!: Repository;
      await mount(null, device, (ctx) => (repo = defaultRepoFactory(ctx)));
      await screen.findByTestId('rta');
      await settle();
      const text = await exportJson(repo, new Date());
      const services = createServices(repo, () => 1000);
      await act(() => services.createAccount({ name: 'Cash', type: 'cash', currency: 'IQD', startingBalance: 9_000 }));
      await waitFor(() => expect(screen.getByTestId('rta')).toHaveTextContent('9000'));
      const disk = memoryFolder();
      await act(async () => {
        const r = await prepareRestore({ ...restoreDeps!, folder: async () => disk.folder }, text);
        await r.replace();
      });
      await waitFor(() => expect(screen.getByTestId('rta')).toHaveTextContent('0'));
      expect(await repo.list('accounts')).toEqual([]);
      expect(disk.files.size).toBe(1);
    });

    test('must sync on a device that syncs, also while no sync has reported yet', async () => {
      const device = testDeviceDb({ 'budget.id': 'b1', 'auth.userId': 'u1' }, prepare);
      await mount(fakeSupabase({ user: { id: 'u1', email: 'a@example.com' } }), device);
      await screen.findByTestId('rta');
      expect(restoreDeps!.sync.enabled).toBe(true);
      // Nothing is entered before the first sync run has ended.
      await act(() => restoreDeps!.settle());
      expect(await items(device)).toEqual([]);
    });
  });

  test('are not read on the web, which has no device database', async () => {
    const real = Platform.OS;
    Platform.OS = 'web' as any;
    try {
      const repo = createMemoryRepository('b1');
      await createServices(repo, () => 1000).seedBudget('Home', []);
      const client = fakeSupabase({ user: { id: 'u1', email: 'a@example.com' }, members: [{ budget_id: 'b1' }] });
      await mount(client, null, () => repo);
      await screen.findByTestId('rta');
      await act(async () => onFocus());
      await settle();
      expect(restoreDeps).toBeNull(); // the web writes row by row, so it can't restore
      expect(mockPhone.reads).toBe(0);
      expect(mockPhone.onStatus).not.toHaveBeenCalled();
    } finally {
      Platform.OS = real;
    }
  });
});
