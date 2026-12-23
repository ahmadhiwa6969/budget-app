import type { CaptureApp, CaptureCurrency } from '../../domain/capture/types';
import type { Account } from '../../domain/types';
import { onBudgetAccounts } from '../transactions/useQuickAddDefaults';

export const CAPTURE_CURRENCIES: readonly CaptureCurrency[] = ['IQD', 'USD'];
const FIELD = { IQD: 'iqdAccountId', USD: 'usdAccountId' } as const;

/** The accounts that captured payments in this currency can go to. */
export const accountsFor = (accounts: Account[], currency: CaptureCurrency): Account[] =>
  onBudgetAccounts(accounts).filter((a) => a.currency === currency);

export const withAccount = (app: CaptureApp, currency: CaptureCurrency, id: string | null): CaptureApp => ({ ...app, [FIELD[currency]]: id });

/** The app's account in this currency, or why the one it was given can no longer be used. */
export function appAccount(app: CaptureApp, currency: CaptureCurrency, accounts: Account[]): { account: Account | null; problem: string | null } {
  const id = app[FIELD[currency]];
  if (id === null) return { account: null, problem: null };
  const account = accountsFor(accounts, currency).find((a) => a.id === id);
  if (account) return { account, problem: null };
  const known = accounts.find((a) => a.id === id);
  const what = !known ? `The ${currency} account was deleted.` : known.closed ? `${known.name} is closed.` : `${known.name} can't be used.`;
  return { account: null, problem: `${what} Choose another account.` };
}

/** The app with only the accounts that can be used. */
export const withUsableAccounts = (app: CaptureApp, accounts: Account[]): CaptureApp =>
  CAPTURE_CURRENCIES.reduce((a, c) => withAccount(a, c, appAccount(app, c, accounts).account?.id ?? null), app);

export const hasAccount = (app: CaptureApp): boolean => app.iqdAccountId !== null || app.usdAccountId !== null;
