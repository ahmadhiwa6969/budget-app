import type { createRateServices } from '../../data/rateServices';
import type { Repository } from '../../data/repository';
import type { Services } from '../../data/services';
import { effectiveRate } from '../../domain/rates';
import { SYSTEM_CATEGORIES } from '../../domain/starterCategories';
import type { Account, Category, RateEntry } from '../../domain/types';
import type { OnboardingDraft } from './draft';

export type OnboardingData = {
  repo: Repository;
  services: Services;
  rateServices: ReturnType<typeof createRateServices>;
};

export type OnboardingDeps = {
  /** The budget this device already has (resuming after an interrupted run), else null. */
  budgetId: string | null;
  createBudget(name: string): Promise<string>;
  /** Resolves with the data layer for the current budget once it is loaded. */
  getData(): Promise<OnboardingData>;
  fetchFn?: typeof fetch;
};

export const NO_USD_RATE = 'Enter the USD rate so your dollar balance can be counted.';

/**
 * Writes the draft: budget → categories → rates → accounts. Safe to run again after a failure:
 * an existing budget is reused, a seeded budget is not seeded twice and existing accounts are kept.
 */
export async function completeOnboarding(draft: OnboardingDraft, deps: OnboardingDeps): Promise<void> {
  const accounts = draft.accounts.filter((a) => a.enabled);
  if (accounts.some((a) => a.currency === 'USD' && a.startingBalance !== 0) && draft.usdRateMilli === null)
    throw new Error(NO_USD_RATE);

  const budgetId = deps.budgetId ?? (await deps.createBudget(draft.name));
  if (!budgetId) throw new Error('Could not create the budget.');
  const { repo, services, rateServices } = await deps.getData();

  // Seeded only once every system category exists; seedBudget fills in just what a failed run missed.
  const keys = new Set((await repo.list<Category>('categories')).map((c) => c.systemKey));
  if (!SYSTEM_CATEGORIES.every((c) => keys.has(c.systemKey)))
    await services.seedBudget(draft.name, draft.selectedCategories);

  await rateServices.refreshRates({ fetchFn: deps.fetchFn });
  const hasRate = async (c: Account['currency']) => effectiveRate(c, await repo.list<RateEntry>('rates')) !== null;
  if (
    draft.usdRateMilli !== null &&
    (draft.usdRateMilli !== draft.liveUsdRateMilli || !(await hasRate('USD')))
  )
    await rateServices.setManualRate('USD', draft.usdRateMilli);

  // Check every rate first so a missing one never leaves half the accounts created.
  for (const a of accounts)
    if (a.startingBalance !== 0 && !(await hasRate(a.currency)))
      throw new Error(`No exchange rate for ${a.currency}. Remove its balance or set a rate in Settings → Rates.`);

  const existing = await repo.list<Account>('accounts');
  for (const a of accounts) {
    if (existing.some((e) => e.name === a.name.trim() && e.currency === a.currency)) continue;
    await services.createAccount({
      name: a.name,
      type: a.type,
      currency: a.currency,
      startingBalance: a.startingBalance,
    });
  }
}
