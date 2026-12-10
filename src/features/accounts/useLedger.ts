import { useMemo } from 'react';
import type { Account, Category, Payee, RateEntry, Transaction } from '../../domain/types';
import { useRows } from '../shared/useRows';
import type { Ledger } from './balances';

/** Accounts, transactions, categories, payees and rates; null until all are loaded. Live-updating. */
export function useLedger(): (Ledger & { rates: RateEntry[] }) | null {
  const accounts = useRows<Account>('accounts');
  const transactions = useRows<Transaction>('transactions');
  const categories = useRows<Category>('categories');
  const payees = useRows<Payee>('payees');
  const rates = useRows<RateEntry>('rates');
  return useMemo(
    () =>
      accounts && transactions && categories && payees && rates
        ? { accounts, transactions, categories, payees, rates }
        : null,
    [accounts, transactions, categories, payees, rates],
  );
}
