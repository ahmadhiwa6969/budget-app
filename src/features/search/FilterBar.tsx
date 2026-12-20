import React, { useState } from 'react';
import { ScrollView, StyleSheet } from 'react-native';
import { DATE_PRESETS, type SearchFilters, type TxType } from '../../domain/search';
import type { Account, Category, CategoryGroup, Payee } from '../../domain/types';
import { Chip } from '../../ui/components';
import { theme } from '../../ui/theme';
import { MONTHS } from '../transactions/format';
import { categoryName } from '../transactions/useQuickAddDefaults';
import { AccountsSheet, CategorySheet, DateSheet } from './FilterSheets';

const TYPE_CHIPS: { key: TxType; label: string }[] = [
  { key: 'expense', label: 'Expense' },
  { key: 'income', label: 'Income' },
  { key: 'transfer', label: 'Transfer' },
];

/** `1 Dec – 15 Dec 2026`; the year shows on both ends when they differ, once for a single day. */
export function rangeLabel(from: string, to: string): string {
  const part = (d: string) => `${Number(d.slice(8, 10))} ${MONTHS[Number(d.slice(5, 7)) - 1]}`;
  if (from === to) return `${part(from)} ${from.slice(0, 4)}`;
  if (from.slice(0, 4) === to.slice(0, 4)) return `${part(from)} – ${part(to)} ${to.slice(0, 4)}`;
  return `${part(from)} ${from.slice(0, 4)} – ${part(to)} ${to.slice(0, 4)}`;
}

function dateChipLabel(f: SearchFilters): string {
  if (f.date === 'custom' && f.from !== null && f.to !== null) return rangeLabel(f.from, f.to);
  return DATE_PRESETS.find((p) => p.key === f.date)!.label;
}

/** The filter chips under the search box; Date, Accounts and Category open sheets, the rest toggle. */
export function FilterBar({
  filters,
  onChange,
  accounts,
  categories,
  groups,
  payees,
  today,
}: {
  filters: SearchFilters;
  onChange: (f: SearchFilters) => void;
  accounts: Account[];
  categories: Category[];
  groups: CategoryGroup[];
  payees: Payee[];
  today: string;
}) {
  const [sheet, setSheet] = useState<'date' | 'accounts' | 'category' | null>(null);
  const set = (patch: Partial<SearchFilters>) => onChange({ ...filters, ...patch });
  const close = () => setSheet(null);

  const accountLabel = () => {
    const n = filters.accountIds.length;
    if (n === 0) return 'Accounts';
    if (n === 1) return accounts.find((a) => a.id === filters.accountIds[0])?.name ?? '1 account';
    return `${n} accounts`;
  };
  const categoryLabel = () => {
    const c = filters.category;
    if (c === null) return 'Category';
    if (c.kind === 'group') return groups.find((g) => g.id === c.id)?.name ?? 'Category';
    const found = categories.find((x) => x.id === c.id);
    return found ? categoryName(found) : 'Category';
  };
  const payeeName =
    filters.payeeId === null ? null : (payees.find((p) => p.id === filters.payeeId)?.name ?? 'Unknown payee');

  return (
    <>
      <ScrollView
        testID="filter-bar"
        horizontal
        showsHorizontalScrollIndicator={false}
        keyboardShouldPersistTaps="handled"
        style={styles.scroll}
        contentContainerStyle={styles.bar}
      >
        {payeeName !== null ? (
          <Chip
            label={`Payee: ${payeeName} ✕`}
            accessibilityLabel={`Remove payee filter ${payeeName}`}
            selected
            onPress={() => set({ payeeId: null })}
          />
        ) : null}
        <Chip label={dateChipLabel(filters)} selected={filters.date !== 'all'} onPress={() => setSheet('date')} />
        <Chip label={accountLabel()} selected={filters.accountIds.length > 0} onPress={() => setSheet('accounts')} />
        <Chip label={categoryLabel()} selected={filters.category !== null} onPress={() => setSheet('category')} />
        {TYPE_CHIPS.map((t) => (
          <Chip
            key={t.key}
            label={t.label}
            selected={filters.type === t.key}
            onPress={() => set({ type: filters.type === t.key ? null : t.key })}
          />
        ))}
        <Chip
          label="Needs approval"
          selected={filters.needsApproval}
          onPress={() => set({ needsApproval: !filters.needsApproval })}
        />
      </ScrollView>
      {sheet === 'date' ? (
        <DateSheet
          filters={filters}
          today={today}
          onPreset={(date) => {
            set({ date, from: null, to: null });
            close();
          }}
          onCustom={(from, to) => {
            set({ date: 'custom', from, to });
            close();
          }}
          onClose={close}
        />
      ) : null}
      {sheet === 'accounts' ? (
        <AccountsSheet
          accounts={accounts}
          selected={filters.accountIds}
          onChange={(accountIds) => set({ accountIds })}
          onClose={close}
        />
      ) : null}
      {sheet === 'category' ? (
        <CategorySheet
          categories={categories}
          groups={groups}
          selected={filters.category}
          onPick={(category) => {
            set({ category });
            close();
          }}
          onClose={close}
        />
      ) : null}
    </>
  );
}

const styles = StyleSheet.create({
  // A horizontal ScrollView in a column would otherwise stretch to fill the free height.
  scroll: { flexGrow: 0, flexShrink: 0 },
  bar: { alignItems: 'center', gap: theme.space(2), paddingHorizontal: theme.space(4), paddingVertical: theme.space(2) },
});
