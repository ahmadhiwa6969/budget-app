import { useMemo } from 'react';
import type { ReportInput } from '../../domain/reports';
import type { Account, Assignment, Category, CategoryGroup, RateEntry, Subtransaction, Transaction } from '../../domain/types';
import { useRows } from '../shared/useRows';

/** Everything the reports read, live; null until every table has loaded. */
export function useReportInput(): ReportInput | null {
  const accounts = useRows<Account>('accounts');
  const groups = useRows<CategoryGroup>('category_groups');
  const categories = useRows<Category>('categories');
  const transactions = useRows<Transaction>('transactions');
  const subtransactions = useRows<Subtransaction>('subtransactions');
  const assignments = useRows<Assignment>('assignments');
  const rates = useRows<RateEntry>('rates');
  return useMemo(
    () =>
      accounts && groups && categories && transactions && subtransactions && assignments && rates
        ? { accounts, groups, categories, transactions, subtransactions, assignments, rates }
        : null,
    [accounts, groups, categories, transactions, subtransactions, assignments, rates],
  );
}
