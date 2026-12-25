import React from 'react';
import { Platform } from 'react-native';
import { act, fireEvent, render, screen, waitFor } from '@testing-library/react-native';
import { getSetting, setSetting } from '../../src/data/sqliteRepository';
import type { Repository } from '../../src/data/repository';
import type { Services } from '../../src/data/services';
import { MAX_BACKUP_BYTES } from '../../src/domain/backup';
import { effectiveRate } from '../../src/domain/rates';
import type { RateEntry } from '../../src/domain/types';
import { DataProvider, useDataReady, useRepo, useServices } from '../../src/features/data';
import { SessionProvider } from '../../src/features/session';
import { ExportScreen } from '../../src/features/settings/ExportScreen';
import { MoreScreen } from '../../src/features/settings/MoreScreen';
import { RatesScreen } from '../../src/features/settings/RatesScreen';
import { SecurityScreen } from '../../src/features/settings/SecurityScreen';
import { shareFile } from '../../src/platform/export';
import { testDeviceDb } from '../support/sessionFakes';

const mockFetchLive = jest.fn(async (): Promise<Record<string, number>> => ({}));
jest.mock('../../src/platform/fx', () => ({ fetchLiveRates: (...a: unknown[]) => (mockFetchLive as any)(...a) }));
let mockJson: string | null = null;
jest.mock('../../src/platform/export', () => ({
  ...jest.requireActual('../../src/platform/export'),
  exportJson: async (repo: never) => mockJson ?? jest.requireActual('../../src/platform/export').exportJson(repo),
  shareFile: jest.fn(async () => undefined),
}));

jest.mock('react-native-safe-area-context', () => ({ useSafeAreaInsets: () => ({ top: 0, bottom: 0, left: 0, right: 0 }) }));

const mockPush = jest.fn();
const mockBack = jest.fn();
jest.mock('expo-router', () => {
  const R = jest.requireActual('react');
  return {
    ...jest.requireActual('expo-router'),
    // Export is also where a restore begins. That is tested in the real shell: restore/restoreScreen.test.tsx.
    useNavigation: () => ({}),
    useRoute: () => ({ key: 'settings/export' }),
    useRouter: () => ({ push: mockPush, back: mockBack, navigate: jest.fn(), replace: jest.fn() }),
    useFocusEffect: (cb: () => void) => R.useEffect(() => cb(), [cb]),
  };
});

type Out = { services?: Services; repo?: Repository };
function Probe({ out, children }: { out: Out; children: () => React.ReactNode }) {
  return useDataReady() ? <Inner out={out}>{children}</Inner> : null;
}
function Inner({ out, children }: { out: Out; children: () => React.ReactNode }) {
  out.services = useServices();
  out.repo = useRepo();
  return <>{children()}</>;
}

async function mount(
  seed: (s: Services, repo: Repository) => Promise<void>,
  ui: () => React.ReactNode,
  settings: Record<string, string> = { 'budget.id': 'b1' },
) {
  const out: Out = {};
  const device = testDeviceDb(settings);
  let ready = false;
  const view = { render: () => (ready ? ui() : null) };
  const tree = () => (
    <SessionProvider client={null} deviceDb={device}>
      <DataProvider>
        <Probe out={out}>{view.render}</Probe>
      </DataProvider>
    </SessionProvider>
  );
  const r = await render(tree());
  await waitFor(() => expect(out.services).toBeDefined());
  const { services, repo } = out as Required<Out>;
  await act(async () => {
    await services.seedBudget('Home', ['Groceries']);
    await seed(services, repo);
  });
  ready = true;
  await r.rerender(tree());
  return { services, repo, db: () => device.opened[0], rerender: () => r.rerender(tree()) };
}

const liveUsd = (repo: Repository, rateMilli = 1_310_000) =>
  repo.upsert<RateEntry>('rates', {
    currency: 'USD', rateMilli, source: 'live', effectiveAt: '2026-12-09T08:30:00.000Z', cleared: false,
  });

beforeEach(() => {
  jest.clearAllMocks();
  mockFetchLive.mockResolvedValue({});
});

describe('rates screen', () => {
  test('manual rate override shows and clears', async () => {
    const { repo } = await mount(
      async (s, repo) => {
        await s.createAccount({ name: 'Dollars', type: 'cash', currency: 'USD', startingBalance: 0 });
        await liveUsd(repo);
      },
      () => <RatesScreen />,
    );
    expect(await screen.findByText('Live 1,310')).toBeTruthy();
    expect(screen.queryByText('Use live rate')).toBeNull();

    await fireEvent.changeText(screen.getByLabelText('USD manual rate'), '1500.5');
    await fireEvent.press(screen.getByRole('button', { name: 'Save USD rate' }));
    expect(await screen.findByText('Manual 1,500.5 in use')).toBeTruthy();
    expect(effectiveRate('USD', await repo.list<RateEntry>('rates'))).toBe(1_500_500);

    await fireEvent.press(screen.getByRole('button', { name: 'Use live rate' }));
    await waitFor(() => expect(screen.queryByText('Use live rate')).toBeNull());
    expect(screen.getByText('Live 1,310')).toBeTruthy();
    expect(effectiveRate('USD', await repo.list<RateEntry>('rates'))).toBe(1_310_000);
  });

  test('USD is always listed; invalid input is rejected inline; other account currencies appear', async () => {
    await mount(
      async (s) => {
        await s.createAccount({ name: 'Euros', type: 'cash', currency: 'EUR', startingBalance: 0 });
      },
      () => <RatesScreen />,
    );
    expect(await screen.findByLabelText('USD manual rate')).toBeTruthy();
    expect(screen.getByLabelText('EUR manual rate')).toBeTruthy();
    expect(screen.queryByLabelText('GBP manual rate')).toBeNull();
    expect(screen.getAllByText('No rate yet').length).toBe(2);
    await fireEvent.changeText(screen.getByLabelText('USD manual rate'), 'abc');
    await fireEvent.press(screen.getByRole('button', { name: 'Save USD rate' }));
    expect(await screen.findByText('Enter a rate like 1310 or 1310.5')).toBeTruthy();
  });

  test('Refresh now fetches live rates and shows offline errors inline', async () => {
    await mount(
      async (s) => {
        await s.createAccount({ name: 'Dollars', type: 'cash', currency: 'USD', startingBalance: 0 });
      },
      () => <RatesScreen />,
    );
    mockFetchLive.mockRejectedValueOnce(new Error('Network request failed'));
    await fireEvent.press(await screen.findByRole('button', { name: 'Refresh now' }));
    expect(await screen.findByText('Network request failed')).toBeTruthy();
    mockFetchLive.mockResolvedValueOnce({ USD: 1_320_000 });
    await fireEvent.press(screen.getByRole('button', { name: 'Refresh now' }));
    expect(await screen.findByText('Live 1,320')).toBeTruthy();
    expect(screen.queryByText('Network request failed')).toBeNull();
  });
});

describe('security screen', () => {
  test('toggle and timeout write the settings the app lock reads', async () => {
    const { db } = await mount(async () => undefined, () => <SecurityScreen />);
    const toggle = await screen.findByLabelText('App lock');
    expect(toggle.props.value).toBe(true);
    await fireEvent(toggle, 'valueChange', false);
    await waitFor(async () => expect(await getSetting(db(), 'lock.enabled')).toBe('false'));
    await fireEvent(screen.getByLabelText('App lock'), 'valueChange', true);
    await waitFor(async () => expect(await getSetting(db(), 'lock.enabled')).toBe('true'));

    expect(screen.getByRole('button', { name: '1 min' }).props.accessibilityState.selected).toBe(true);
    await fireEvent.press(screen.getByRole('button', { name: '5 min' }));
    await waitFor(async () => expect(await getSetting(db(), 'lock.timeoutSec')).toBe('300'));
    await fireEvent.press(screen.getByRole('button', { name: 'Immediately' }));
    await waitFor(async () => expect(await getSetting(db(), 'lock.timeoutSec')).toBe('0'));
    expect(screen.getByRole('button', { name: 'Immediately' }).props.accessibilityState.selected).toBe(true);
  });

  test('"Show amounts on widgets" is on by default and stores 0/1 under widgets.showAmounts', async () => {
    const { db } = await mount(async () => undefined, () => <SecurityScreen />);
    const toggle = await screen.findByLabelText('Show amounts on widgets');
    expect(toggle.props.value).toBe(true);
    await fireEvent(toggle, 'valueChange', false);
    await waitFor(async () => expect(await getSetting(db(), 'widgets.showAmounts')).toBe('0'));
    expect(screen.getByLabelText('Show amounts on widgets').props.value).toBe(false);
    await fireEvent(screen.getByLabelText('Show amounts on widgets'), 'valueChange', true);
    await waitFor(async () => expect(await getSetting(db(), 'widgets.showAmounts')).toBe('1'));
  });

  test('shows a stored widget amounts setting', async () => {
    await mount(async () => undefined, () => <SecurityScreen />, { 'budget.id': 'b1', 'widgets.showAmounts': '0' });
    expect((await screen.findByLabelText('Show amounts on widgets')).props.value).toBe(false);
  });

  test('shows stored values', async () => {
    await mount(async () => undefined, () => <SecurityScreen />, {
      'budget.id': 'b1', 'lock.enabled': 'false', 'lock.timeoutSec': '300',
    });
    expect((await screen.findByLabelText('App lock')).props.value).toBe(false);
    expect(screen.getByRole('button', { name: '5 min' }).props.accessibilityState.selected).toBe(true);
  });
});

describe('export screen', () => {
  test('shares the JSON and CSV files', async () => {
    await mount(
      async (s) => {
        await s.createAccount({ name: 'Cash', type: 'cash', currency: 'IQD', startingBalance: 1000 });
      },
      () => <ExportScreen />,
    );
    await fireEvent.press(await screen.findByRole('button', { name: 'Export budget (JSON)' }));
    await waitFor(() => expect(shareFile).toHaveBeenCalledTimes(1));
    const [name, content, mime] = (shareFile as jest.Mock).mock.calls[0];
    expect(name).toMatch(/^budget-\d{4}-\d{2}-\d{2}\.json$/);
    expect(mime).toBe('application/json');
    expect(JSON.parse(content).version).toBe(1);

    await fireEvent.press(screen.getByRole('button', { name: 'Export all transactions as CSV' }));
    await waitFor(() => expect(shareFile).toHaveBeenCalledTimes(2));
    const [csvName, csv, csvMime] = (shareFile as jest.Mock).mock.calls[1];
    expect(csvName).toMatch(/^transactions-\d{4}-\d{2}-\d{2}\.csv$/);
    expect(csvMime).toBe('text/csv');
    expect(csv.split('\r\n')[0]).toBe('\uFEFFDate,Account,Payee,Category group,Category,Memo,Amount,Currency,Amount IQD,Transfer account,Approved');
  });

  // What a restore counts is bytes: an Arabic letter has two.
  test.each([
    ['one byte too many', 'a'.repeat(MAX_BACKUP_BYTES + 1), true],
    ['the most that can be restored', 'a'.repeat(MAX_BACKUP_BYTES), false],
    ['Arabic text', 'ب'.repeat(MAX_BACKUP_BYTES / 2 + 1), true],
    ['the most Arabic text', 'ب'.repeat(MAX_BACKUP_BYTES / 2), false],
  ])('a backup that is too big to restore is still given, and says so: %s', async (_, json, isTooBig) => {
    mockJson = json;
    try {
      await mount(async () => undefined, () => <ExportScreen />);
      await fireEvent.press(await screen.findByRole('button', { name: 'Export budget (JSON)' }));
      expect(await screen.findByText(/^Exported budget-/)).toBeTruthy();
      expect(shareFile).toHaveBeenCalledTimes(1);
      expect(screen.queryAllByText(/over 50 MB, so Budget can't restore it/)).toHaveLength(isTooBig ? 1 : 0);
    } finally {
      mockJson = null;
    }
  });

  test('a failing share shows the error', async () => {
    (shareFile as jest.Mock).mockRejectedValueOnce(new Error('Sharing is not available'));
    await mount(async () => undefined, () => <ExportScreen />);
    await fireEvent.press(await screen.findByRole('button', { name: 'Export budget (JSON)' }));
    expect(await screen.findByText('Sharing is not available')).toBeTruthy();
  });
});

describe('more screen', () => {
  test('links to categories, rates, security, export', async () => {
    await mount(async () => undefined, () => <MoreScreen />);
    await fireEvent.press(await screen.findByRole('button', { name: /^Categories/ }));
    expect(mockPush).toHaveBeenLastCalledWith('/categories');
    await fireEvent.press(screen.getByRole('button', { name: /^Rates/ }));
    expect(mockPush).toHaveBeenLastCalledWith('/settings/rates');
    await fireEvent.press(screen.getByRole('button', { name: /^Security/ }));
    expect(mockPush).toHaveBeenLastCalledWith('/settings/security');
    await fireEvent.press(screen.getByRole('button', { name: /^Backup and export/ }));
    expect(mockPush).toHaveBeenLastCalledWith('/settings/export');
  });

  test('More → Data has Import from Money Lover, which pushes /settings/import', async () => {
    await mount(async () => undefined, () => <MoreScreen />);
    await fireEvent.press(await screen.findByRole('button', { name: /^Import from Money Lover/ }));
    expect(mockPush).toHaveBeenLastCalledWith('/settings/import');
  });

  test('More has a Search row that pushes /search', async () => {
    await mount(async () => undefined, () => <MoreScreen />);
    await fireEvent.press(await screen.findByRole('button', { name: /^Search/ }));
    expect(mockPush).toHaveBeenLastCalledWith('/search');
  });

  test('the Payment capture row shows on Android and not on the web', async () => {
    const os = jest.replaceProperty(Platform, 'OS', 'android');
    try {
      const { rerender } = await mount(async () => undefined, () => <MoreScreen key={Platform.OS} />);
      expect(await screen.findByText('Read payments from your bank apps')).toBeTruthy();
      await fireEvent.press(screen.getByRole('button', { name: /^Payment capture/ }));
      expect(mockPush).toHaveBeenLastCalledWith('/settings/capture');
      os.replaceValue('web');
      await rerender();
      await screen.findByRole('button', { name: /^Search/ });
      expect(screen.queryByText('Payment capture')).toBeNull();
    } finally {
      os.restore();
    }
  });

  test('Show tips again clears every tip key and confirms', async () => {
    const { db } = await mount(async () => undefined, () => <MoreScreen />);
    await act(async () => {
      await setSetting(db(), 'tip:plan', '1');
      await setSetting(db(), 'tip:add', '1');
    });
    await fireEvent.press(await screen.findByRole('button', { name: /^Show tips again/ }));
    expect(await screen.findByText('Tips will show again.')).toBeTruthy();
    expect(await getSetting(db(), 'tip:plan')).toBeNull();
    expect(await getSetting(db(), 'tip:add')).toBeNull();
    expect(await getSetting(db(), 'budget.id')).toBe('b1');
  });
});
