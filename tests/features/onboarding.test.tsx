import Database from 'better-sqlite3';
import { drizzle } from 'drizzle-orm/better-sqlite3';
import { migrate } from 'drizzle-orm/better-sqlite3/migrator';
import React from 'react';
import { act, fireEvent, render, screen, waitFor } from '@testing-library/react-native';
import { createRateServices } from '../../src/data/rateServices';
import type { Repository } from '../../src/data/repository';
import { today } from '../../src/data/serviceUtils';
import { createServices } from '../../src/data/services';
import { createSqliteRepository, getSetting } from '../../src/data/sqliteRepository';
import { computeBudget } from '../../src/domain/budget';
import { effectiveRate } from '../../src/domain/rates';
import type {
  Account,
  Assignment,
  Budget,
  Category,
  RateEntry,
  Subtransaction,
  Transaction,
} from '../../src/domain/types';
import { DataProvider } from '../../src/features/data';
import { type OnboardingData, completeOnboarding } from '../../src/features/onboarding/completeOnboarding';
import { initialDraft, type OnboardingDraft } from '../../src/features/onboarding/draft';
import { OnboardingFlow } from '../../src/features/onboarding/OnboardingFlow';
import { RTA_TIP } from '../../src/features/onboarding';
import { routeFor, SessionProvider } from '../../src/features/session';
import { STARTER_CATEGORIES } from '../../src/domain/starterCategories';
import { testDeviceDb } from '../support/sessionFakes';

const MONTH = today().slice(0, 7);
const liveFetch = (iqdPerUsd: number): typeof fetch =>
  (async () => ({ ok: true, json: async () => ({ rates: { IQD: iqdPerUsd, USD: 1 } }) })) as any;
const offlineFetch: typeof fetch = (async () => {
  throw new TypeError('Network request failed');
}) as any;

/** A real SQLite repo plus services whose rates cache reloads on writes, like DataProvider. */
async function setup() {
  const db = drizzle(new Database(':memory:'));
  migrate(db, { migrationsFolder: './drizzle' });
  const repo: Repository = createSqliteRepository(db as any, 'b1');
  let rates: RateEntry[] = [];
  const reload = async () => {
    rates = await repo.list<RateEntry>('rates');
  };
  repo.onChange((t) => {
    if (t === 'rates') void reload();
  });
  const data: OnboardingData = {
    repo,
    services: createServices(repo, (c) => {
      const r = effectiveRate(c, rates);
      if (r === null) throw new Error(`No exchange rate for ${c}.`);
      return r;
    }),
    rateServices: createRateServices(repo),
  };
  const createBudget = jest.fn(async (name: string) => {
    await repo.upsert<Budget>('budgets', { name, baseCurrency: 'IQD' });
    return 'b1';
  });
  return { repo, data, createBudget, getData: async () => data };
}

const draftWith = (patch: Partial<OnboardingDraft>): OnboardingDraft => ({ ...initialDraft(), ...patch });
const only = (draft: OnboardingDraft, ...names: string[]): OnboardingDraft => ({
  ...draft,
  accounts: draft.accounts.map((a) => ({ ...a, enabled: names.includes(a.name) })),
});
const setBalance = (draft: OnboardingDraft, name: string, startingBalance: number): OnboardingDraft => ({
  ...draft,
  accounts: draft.accounts.map((a) => (a.name === name ? { ...a, startingBalance } : a)),
});

async function view(repo: Repository) {
  const [accounts, categories, transactions, subtransactions, assignments] = await Promise.all([
    repo.list<Account>('accounts'),
    repo.list<Category>('categories'),
    repo.list<Transaction>('transactions'),
    repo.list<Subtransaction>('subtransactions'),
    repo.list<Assignment>('assignments'),
  ]);
  return computeBudget({ accounts, categories, transactions, subtransactions, assignments }, MONTH);
}

describe('completeOnboarding', () => {
  test('creates budget, chosen accounts with starting balances and chosen categories; RTA is the IQD sum', async () => {
    const { repo, createBudget, getData } = await setup();
    let draft = only(initialDraft(), 'Qi Card', 'Cash · wallet');
    draft = setBalance(setBalance(draft, 'Qi Card', 1_240_000), 'Cash · wallet', 85_000);
    draft = { ...draft, name: 'Home', selectedCategories: ['Groceries', 'Rent'] };

    await completeOnboarding(draft, { budgetId: null, createBudget, getData, fetchFn: liveFetch(1310) });

    expect(createBudget).toHaveBeenCalledWith('Home');
    const accounts = await repo.list<Account>('accounts');
    expect(accounts.map((a) => a.name).sort()).toEqual(['Cash · wallet', 'Qi Card']);
    expect(accounts.find((a) => a.name === 'Qi Card')).toMatchObject({ type: 'card', currency: 'IQD' });
    const names = (await repo.list<Category>('categories')).map((c) => c.name);
    expect(names).toEqual(expect.arrayContaining(['Groceries', 'Rent', 'Inflow: Ready to Assign']));
    expect(names).not.toContain('Fuel');
    expect((await view(repo)).readyToAssign).toBe(1_325_000);
  });

  test('resuming with an existing budget id does not create a second budget', async () => {
    const { repo, createBudget, getData } = await setup();
    await repo.upsert<Budget>('budgets', { name: 'Home', baseCurrency: 'IQD' });
    const draft = setBalance(only(initialDraft(), 'Qi Card'), 'Qi Card', 500);
    await completeOnboarding({ ...draft, name: 'Home' }, { budgetId: 'b1', createBudget, getData, fetchFn: offlineFetch });
    expect(createBudget).not.toHaveBeenCalled();
    expect(await repo.list<Budget>('budgets')).toHaveLength(1);
    expect((await view(repo)).readyToAssign).toBe(500);
  });

  test('a retry after a partial run seeds and creates accounts only once', async () => {
    const { repo, createBudget, getData } = await setup();
    const draft = setBalance(only(initialDraft(), 'Qi Card'), 'Qi Card', 500);
    const deps = { budgetId: null, createBudget, getData, fetchFn: offlineFetch };
    await completeOnboarding(draft, deps);
    await completeOnboarding(draft, { ...deps, budgetId: 'b1' });
    expect(await repo.list<Account>('accounts')).toHaveLength(1);
    expect((await view(repo)).readyToAssign).toBe(500);
  });

  test('a USD account with a balance books at the manual rate when offline', async () => {
    const { repo, createBudget, getData } = await setup();
    let draft = only(initialDraft(), 'USD cash');
    draft = setBalance(draft, 'USD cash', 10_000); // $100.00
    draft = { ...draft, usdRateMilli: 1_500_000, liveUsdRateMilli: null };
    await completeOnboarding(draft, { budgetId: null, createBudget, getData, fetchFn: offlineFetch });
    const rates = await repo.list<RateEntry>('rates');
    expect(rates).toEqual([expect.objectContaining({ currency: 'USD', source: 'manual', rateMilli: 1_500_000 })]);
    const [t] = await repo.list<Transaction>('transactions', { kind: 'adjustment' });
    expect(t).toMatchObject({ amount: 10_000, rateMilli: 1_500_000, amountIqd: 150_000 });
    expect((await view(repo)).readyToAssign).toBe(150_000);
  });

  test('an unchanged live rate is not saved as a manual rate; a changed one is', async () => {
    const a = await setup();
    await completeOnboarding(
      draftWith({ usdRateMilli: 1_310_000, liveUsdRateMilli: 1_310_000 }),
      { budgetId: null, createBudget: a.createBudget, getData: a.getData, fetchFn: liveFetch(1310) },
    );
    expect((await a.repo.list<RateEntry>('rates')).map((r) => r.source)).toEqual(['live']);

    const b = await setup();
    await completeOnboarding(
      draftWith({ usdRateMilli: 1_400_000, liveUsdRateMilli: 1_310_000 }),
      { budgetId: null, createBudget: b.createBudget, getData: b.getData, fetchFn: liveFetch(1310) },
    );
    const rates = await b.repo.list<RateEntry>('rates');
    expect(effectiveRate('USD', rates)).toBe(1_400_000);
    expect(rates.map((r) => r.source).sort()).toEqual(['live', 'manual']);
  });

  test('a USD balance with no rate fails before anything is created', async () => {
    const { repo, createBudget, getData } = await setup();
    const draft = { ...setBalance(only(initialDraft(), 'USD cash'), 'USD cash', 10_000), usdRateMilli: null };
    await expect(
      completeOnboarding(draft, { budgetId: null, createBudget, getData, fetchFn: offlineFetch }),
    ).rejects.toThrow('Enter the USD rate');
    expect(createBudget).not.toHaveBeenCalled();
    expect(await repo.list<Account>('accounts')).toEqual([]);
  });

  test('a balance in another foreign currency with no rate fails before accounts are created', async () => {
    const { repo, createBudget, getData } = await setup();
    const draft = draftWith({
      accounts: [{ key: 'x', name: 'Euros', type: 'cash', currency: 'EUR', startingBalance: 5_000, enabled: true }],
    });
    await expect(
      completeOnboarding(draft, { budgetId: null, createBudget, getData, fetchFn: offlineFetch }),
    ).rejects.toThrow('No exchange rate for EUR');
    expect(await repo.list<Account>('accounts')).toEqual([]);
  });
});

describe('routeFor with onboarding state', () => {
  const user = { id: 'u', email: null };
  test('an unseeded budget goes to onboarding; a seeded one leaves it', () => {
    expect(routeFor({ user, budgetId: 'b', seeded: false }, ['(tabs)', 'plan'])).toBe('/onboarding');
    expect(routeFor({ user, budgetId: 'b', seeded: false }, ['onboarding'])).toBeNull();
    expect(routeFor({ user, budgetId: 'b', seeded: true }, ['onboarding'])).toBe('/plan');
    expect(routeFor({ user, budgetId: 'b', seeded: null }, ['(tabs)', 'plan'])).toBeNull();
  });
  test('onboarding in progress is never navigated away from', () => {
    expect(routeFor({ user, budgetId: 'b', seeded: true, holdOnboarding: true }, ['onboarding'])).toBeNull();
  });
});

describe('RTA_TIP', () => {
  test('has the rta id and copy', () => {
    expect(RTA_TIP).toMatchObject({ id: 'rta' });
    expect(RTA_TIP.title.length).toBeGreaterThan(0);
    expect(RTA_TIP.body.length).toBeGreaterThan(0);
    expect(RTA_TIP.body).toContain('Tap it to see where your money is.');
  });
});

const mockReplace = jest.fn();
jest.mock('expo-router', () => ({
  ...jest.requireActual('expo-router'),
  useRouter: () => ({ replace: mockReplace }),
}));

describe('onboarding flow', () => {
  /** Renders the flow and advances to the accounts step. */
  async function openAccounts() {
    const deviceDb = testDeviceDb();
    await render(
      <SessionProvider client={null} deviceDb={deviceDb}>
        <DataProvider>
          <OnboardingFlow fetchFn={liveFetch(1310)} />
        </DataProvider>
      </SessionProvider>,
    );
    const next = async (label = 'Continue') => await fireEvent.press(await screen.findByRole('button', { name: label }));
    await next();
    await fireEvent.changeText(await screen.findByLabelText('Budget name'), 'Our home');
    await next();
    await screen.findByText('Qi Card');
    return { deviceDb, next };
  }
  const offExcept = async (keep: string) => {
    for (const n of ['Qi Card', 'FIB', 'FastPay', 'Cash · wallet', 'Cash · home', 'USD cash'])
      if (n !== keep) await fireEvent(screen.getByLabelText(`Use ${n}`), 'valueChange', false);
  };
  const dbRepo = async (deviceDb: ReturnType<typeof testDeviceDb>) =>
    createSqliteRepository(deviceDb.opened[0], (await getSetting(deviceDb.opened[0], 'budget.id'))!);

  test('two quick taps on Finish create one budget, one seed and one set of accounts', async () => {
    const { deviceDb, next } = await openAccounts();
    await offExcept('Qi Card');
    await next();
    await next(); // categories
    await screen.findByText('Live rate');
    const finish = await screen.findByRole('button', { name: 'Finish' });
    // Both taps land before React re-renders the button as disabled.
    expect(finish.props.onClick).toBeInstanceOf(Function);
    await act(async () => {
      finish.props.onClick();
      finish.props.onClick();
    });
    expect(await screen.findByText("You're all set", {}, { timeout: 5000 })).toBeTruthy();
    const repo = await dbRepo(deviceDb);
    expect(await repo.list<Budget>('budgets')).toHaveLength(1);
    expect(await repo.list<Category>('categories', { systemKey: 'rta' })).toHaveLength(1);
    expect(await repo.list<Account>('accounts')).toHaveLength(1);
  });

  test('entering USD 100.50 stores 10050 minor units', async () => {
    const { deviceDb, next } = await openAccounts();
    await fireEvent.press(screen.getByText('USD cash'));
    for (const k of ['1', '0', '0', '.', '5', '0']) await fireEvent.press((await screen.findAllByText(k)).at(-1)!); // the sheet renders last
    await fireEvent.press(screen.getByRole('button', { name: 'Save account' }));
    expect(await screen.findByText('$100.50')).toBeTruthy();
    await offExcept('USD cash');
    await next();
    await next();
    await screen.findByText('Live rate');
    await next('Finish');
    expect(await screen.findByText("You're all set", {}, { timeout: 5000 })).toBeTruthy();
    const [t] = await (await dbRepo(deviceDb)).list<Transaction>('transactions', { kind: 'adjustment' });
    expect(t).toMatchObject({ amount: 10_050, rateMilli: 1_310_000 });
  });

  test('walks the six steps and creates the budget locally', async () => {
    const errors = jest.spyOn(console, 'error');
    const deviceDb = testDeviceDb();
    await render(
      <SessionProvider client={null} deviceDb={deviceDb}>
        <DataProvider>
          <OnboardingFlow fetchFn={liveFetch(1310)} />
        </DataProvider>
      </SessionProvider>,
    );
    const next = async (label = "Continue") => await fireEvent.press(await screen.findByRole('button', { name: label }));

    expect(await screen.findByText('Give every dinar a job')).toBeTruthy();
    expect(screen.getByText('Plan for big expenses')).toBeTruthy();
    expect(screen.getByText('Roll with the punches')).toBeTruthy();
    expect(screen.getByText('Age your money')).toBeTruthy();
    expect(screen.getByText('Step 1 of 6')).toBeTruthy();
    await next();

    expect(await screen.findByText('Name your budget')).toBeTruthy();
    await fireEvent.changeText(screen.getByLabelText('Budget name'), 'Our home');
    await next();

    expect(await screen.findByText('Qi Card')).toBeTruthy();
    expect(screen.getByText('FIB')).toBeTruthy();
    expect(screen.getByText('FastPay')).toBeTruthy();
    expect(screen.getByText('Cash · home')).toBeTruthy();
    expect(screen.getByText('USD cash')).toBeTruthy();
    // Give Qi Card a balance via its sheet and switch the rest off.
    await fireEvent.press(screen.getByText('Qi Card'));
    for (const k of ['1', '2', '4', '000']) await fireEvent.press(await screen.findByText(k));
    await fireEvent.press(screen.getByRole('button', { name: 'Save account' }));
    for (const n of ['FIB', 'FastPay', 'Cash · wallet', 'Cash · home', 'USD cash'])
      await fireEvent(screen.getByLabelText(`Use ${n}`), 'valueChange', false);
    await next();

    expect(await screen.findByText(STARTER_CATEGORIES[0].group)).toBeTruthy();
    await fireEvent.press(screen.getByRole('button', { name: 'Fuel' })); // untick
    await next();

    expect(await screen.findByText('Live rate')).toBeTruthy();
    await waitFor(() => expect(screen.getByLabelText('USD rate').props.value).toBe('1310'));
    await next('Finish');

    expect(await screen.findByText("You're all set", {}, { timeout: 5000 })).toBeTruthy();
    await fireEvent.press(screen.getByRole('button', { name: 'Start budgeting' }));
    expect(mockReplace).toHaveBeenCalledWith('/(tabs)/plan');
    const db = deviceDb.opened[0];
    const repo = createSqliteRepository(db, (await getSetting(db, 'budget.id'))!);
    expect((await repo.list<Budget>('budgets')).map((b) => b.name)).toEqual(['Our home']);
    expect((await repo.list<Account>('accounts')).map((a) => a.name)).toEqual(['Qi Card']);
    const names = (await repo.list<Category>('categories')).map((c) => c.name);
    expect(names).toContain('Groceries');
    expect(names).not.toContain('Fuel');
    expect((await view(repo)).readyToAssign).toBe(124_000);
    expect(errors).not.toHaveBeenCalled();
    errors.mockRestore();
  });
});
