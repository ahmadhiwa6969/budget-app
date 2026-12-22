import React from 'react';
import { Alert, AppState } from 'react-native';
import { act, render } from '@testing-library/react-native';
import { createMemoryRepository } from '../../../src/data/memoryRepository';
import { createServices } from '../../../src/data/services';
import type { Account, Category } from '../../../src/domain/types';

let mockQueue: any[] = [];
const mockCompleted: any[] = [];
const mockSetSnapshot = jest.fn(async (_s: any) => {});
jest.mock('../../../src/platform/widgets', () => ({
  widgetsAvailable: true,
  takePending: jest.fn(async () => {
    const q = mockQueue;
    mockQueue = [];
    return q;
  }),
  completeEntries: jest.fn(async (r: any[]) => void mockCompleted.push(...r)),
  setSnapshot: (s: any) => mockSetSnapshot(s),
  clearAll: jest.fn(async () => {}),
}));

const mockPush = jest.fn();
jest.mock('expo-router', () => ({ router: { push: (...a: unknown[]) => mockPush(...a) } }));

import { getLiveTarget } from '../../../src/features/widgets/liveTarget';
import { WidgetBridge } from '../../../src/features/widgets/WidgetBridge';

const getRate = (c: string) => (c === 'IQD' ? 1000 : 1_310_000);

async function setup() {
  const repo = createMemoryRepository('b1');
  const services = createServices(repo, getRate as any);
  await services.seedBudget('Home', ['Groceries']);
  const acc = await services.createAccount({ name: 'Cash', type: 'cash', currency: 'IQD', startingBalance: 0 });
  const food = (await repo.list<Category>('categories')).find((c) => c.name === 'Groceries')!.id;
  const ui = <WidgetBridge repo={repo} services={services} budgetId="b1" getRate={getRate as any} db={null} syncStatus="idle" />;
  return { repo, services, acc: acc as Account, food, ui };
}
const flush = () => act(async () => { await new Promise((r) => setTimeout(r, 0)); });

beforeEach(() => {
  mockQueue = [];
  mockCompleted.length = 0;
  mockSetSnapshot.mockClear();
  mockPush.mockClear();
});

describe('WidgetBridge', () => {
  test('publishes a snapshot on mount and again ≤600 ms after a repo change (debounced to one call for a burst of 5 changes)', async () => {
    const s = await setup();
    await render(s.ui);
    await flush();
    expect(mockSetSnapshot).toHaveBeenCalledTimes(1);

    jest.useFakeTimers();
    try {
      await act(async () => {
        for (let i = 0; i < 5; i++) await s.services.createAccount({ name: `A${i}`, type: 'cash', currency: 'IQD', startingBalance: 0 });
      });
      expect(mockSetSnapshot).toHaveBeenCalledTimes(1); // still waiting
      await act(async () => {
        await jest.advanceTimersByTimeAsync(600);
      });
    } finally {
      jest.useRealTimers();
    }
    expect(mockSetSnapshot).toHaveBeenCalledTimes(2);
    expect(mockSetSnapshot.mock.calls[1][0].accounts.map((a: any) => a.name)).toContain('A4');
  });

  test('drains pending entries on mount and when AppState becomes active', async () => {
    const s = await setup();
    mockQueue = [{ clientId: 'e1', budgetId: 'b1', kind: 'expense', amount: 5000, accountId: s.acc.id, categoryId: s.food, date: '2026-12-11' }];
    let listener: (state: string) => void = () => {};
    const sub = { remove: jest.fn() };
    const spy = jest.spyOn(AppState, 'addEventListener').mockImplementation(((_t: string, l: any) => ((listener = l), sub)) as any);
    await render(s.ui);
    await flush();
    expect(mockCompleted).toEqual([{ clientId: 'e1', ok: true, label: 'IQD 5,000 · Groceries' }]);

    mockQueue = [{ clientId: 'e2', budgetId: 'b1', kind: 'expense', amount: 700, accountId: s.acc.id, categoryId: s.food, date: '2026-12-11' }];
    await act(async () => {
      listener('background');
    });
    await flush();
    expect(mockCompleted).toHaveLength(1);
    await act(async () => {
      listener('active');
    });
    await flush();
    expect(mockCompleted.map((r) => r.clientId)).toEqual(['e1', 'e2']);
    spy.mockRestore();
  });

  test('an entry the in-app drain could not save is shown in an alert that can open Add pre-filled', async () => {
    const s = await setup();
    const usd = await s.services.createAccount({ name: 'Dollars', type: 'cash', currency: 'USD', startingBalance: 0 });
    mockQueue = [
      { clientId: 'bad', budgetId: 'b1', kind: 'expense', amount: 2_550, accountId: usd.id, categoryId: 'gone', date: '2026-12-11' },
      { clientId: 'ok', budgetId: 'b1', kind: 'expense', amount: 700, accountId: s.acc.id, categoryId: s.food, date: '2026-12-11' },
    ];
    const alert = jest.spyOn(Alert, 'alert').mockImplementation(() => {});
    try {
      await render(s.ui);
      await flush();
      expect(alert).toHaveBeenCalledTimes(1);
      const [title, message, buttons] = alert.mock.calls[0] as [string, string, { text: string; onPress?: () => void }[]];
      expect(title).toBe("A widget entry wasn't saved");
      expect(message).toContain('$25.50');
      expect(message).toMatch(/not found/);
      expect(buttons.map((b) => b.text)).toEqual(['Dismiss', 'Add it now']);
      buttons[1].onPress!();
      expect(mockPush).toHaveBeenCalledWith({ pathname: '/add', params: { mode: 'expense', accountId: usd.id } });
    } finally {
      alert.mockRestore();
    }
  });

  test.each(['lent', 'repaid', 'borrowed', 'paidBack'] as const)('a failed %s entry opens the Loan tab on that choice', async (kind) => {
    const s = await setup();
    mockQueue = [{ clientId: 'bad', budgetId: 'b1', kind, amount: 700, accountId: s.acc.id, personId: 'gone', categoryId: s.food, date: '2026-12-11' }];
    const alert = jest.spyOn(Alert, 'alert').mockImplementation(() => {});
    try {
      await render(s.ui);
      await flush();
      (alert.mock.calls[0][2] as { onPress?: () => void }[])[1].onPress!();
      expect(mockPush).toHaveBeenCalledWith({ pathname: '/add', params: { mode: 'loan', loan: kind, accountId: s.acc.id } });
    } finally {
      alert.mockRestore();
    }
  });

  test('a drain with no failures shows no alert', async () => {
    const s = await setup();
    mockQueue = [{ clientId: 'ok', budgetId: 'b1', kind: 'expense', amount: 700, accountId: s.acc.id, categoryId: s.food, date: '2026-12-11' }];
    const alert = jest.spyOn(Alert, 'alert').mockImplementation(() => {});
    try {
      await render(s.ui);
      await flush();
      expect(alert).not.toHaveBeenCalled();
    } finally {
      alert.mockRestore();
    }
  });

  test('registers the live target while mounted and clears it on unmount', async () => {
    const s = await setup();
    const out = await render(s.ui);
    await flush();
    expect(getLiveTarget()?.repo).toBe(s.repo);
    expect(getLiveTarget()?.budgetId).toBe("b1");
    await out.unmount();
    expect(getLiveTarget()).toBeNull();
  });
});
