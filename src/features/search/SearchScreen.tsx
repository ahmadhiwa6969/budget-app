import { type Href, useLocalSearchParams, useRouter } from 'expo-router';
import React, { useEffect, useMemo, useState } from 'react';
import { FlatList, StyleSheet, Text, TextInput, View } from 'react-native';
import { today as todayIso } from '../../data/serviceUtils';
import { formatMoney } from '../../domain/money';
import { buildSearchIndex, searchTransactions, type SearchFilters } from '../../domain/search';
import type { CategoryGroup, Subtransaction } from '../../domain/types';
import { searchCsvFileName, shareFile, transactionsCsv } from '../../platform/export';
import { Button, KeyboardSpace, useScreenKeyboard } from '../../ui/components';
import { theme } from '../../ui/theme';
import { registerItems, type RegisterItem } from '../accounts/balances';
import { editHref, useToggleCleared } from '../accounts/registerActions';
import { RegisterRow } from '../accounts/RegisterRow';
import { useLedger } from '../accounts/useLedger';
import { ScreenHeader } from '../categories/ScreenHeader';
import { ManyBar } from '../many/ManyBar';
import { SelectButton, SelectionHeader } from '../many/SelectionHeader';
import { choiceOf, useSelection } from '../many/useSelection';
import { useAction } from '../shared/useAction';
import { useRows } from '../shared/useRows';
import { dateLabel } from '../transactions/format';
import { FilterBar } from './FilterBar';
import { useSearchFilters } from './useSearchFilters';

export const SEARCH_LABEL = 'Search payee, memo, category, account or amount';
const DEBOUNCE_MS = 150;
const ISO_DATE = /^\d{4}-\d{2}-\d{2}$/;

/** `/search`, with optional `payee`, `from` and `to` params (Reports' payee card sets all three). */
export function searchHref(p: { payee?: string; from?: string; to?: string }): Href {
  const params = Object.fromEntries(Object.entries(p).filter(([, v]) => v !== undefined)) as Record<string, string>;
  return (Object.keys(params).length === 0 ? '/search' : { pathname: '/search', params }) as unknown as Href;
}

type ListItem = { kind: 'day'; date: string } | { kind: 'row'; item: RegisterItem };

const one = (v: string | string[] | undefined) => (Array.isArray(v) ? v[0] : v);

/** Route params as filter overrides for this visit: a payee and/or a custom date range. */
function paramFilters(params: { payee?: string | string[]; from?: string | string[]; to?: string | string[] }) {
  const out: Partial<SearchFilters> = {};
  const payee = one(params.payee);
  const from = one(params.from);
  const to = one(params.to);
  if (payee) out.payeeId = payee;
  if (from && to && ISO_DATE.test(from) && ISO_DATE.test(to)) Object.assign(out, { date: 'custom', from, to });
  return out;
}

export function SearchScreen() {
  const router = useRouter();
  const params = useLocalSearchParams<{ payee?: string; from?: string; to?: string }>();
  const [initial] = useState(() => paramFilters(params));
  const fromRoute = Object.keys(initial).length > 0;
  const { filters, setFilters, loaded } = useSearchFilters(initial);
  const ledger = useLedger();
  const groups = useRows<CategoryGroup>('category_groups');
  const subtransactions = useRows<Subtransaction>('subtransactions');
  const toggle = useToggleCleared();
  const [query, setQuery] = useState('');
  const [debounced, setDebounced] = useState('');
  const today = todayIso();

  useEffect(() => {
    const t = setTimeout(() => setDebounced(query), DEBOUNCE_MS);
    return () => clearTimeout(t);
  }, [query]);

  // Rebuilt only when a table reloads, never per keystroke.
  const index = useMemo(
    () =>
      ledger && groups && subtransactions
        ? buildSearchIndex({
            accounts: ledger.accounts,
            categories: ledger.categories,
            groups,
            payees: ledger.payees,
            transactions: ledger.transactions,
            subtransactions,
          })
        : null,
    [ledger, groups, subtransactions],
  );

  const result = useMemo(
    () => (index && loaded ? searchTransactions(index, debounced, filters, today) : null),
    [index, loaded, debounced, filters, today],
  );

  const data = useMemo<ListItem[]>(() => {
    if (!result || !ledger) return [];
    const byId = new Map(registerItems(ledger, { rows: result.hits.map((h) => h.tx) }).map((i) => [i.tx.id, i]));
    const out: ListItem[] = [];
    let day: string | null = null;
    for (const h of result.hits) {
      const item = byId.get(h.tx.id);
      if (!item) continue;
      if (h.tx.date !== day) {
        day = h.tx.date;
        out.push({ kind: 'day', date: day });
      }
      out.push({ kind: 'row', item });
    }
    return out;
  }, [result, ledger]);

  const rows = useMemo(() => data.flatMap((i) => (i.kind === 'row' ? [i.item.tx] : [])), [data]);
  const selection = useSelection(result && ledger ? rows : null);

  const { run, busy, error } = useAction();
  const exportResults = () => {
    if (!result || !ledger || !subtransactions || !groups) return;
    const lookup = {
      accounts: ledger.accounts,
      categories: ledger.categories,
      groups,
      payees: ledger.payees,
      subtransactions,
    };
    void run(() => shareFile(searchCsvFileName(), transactionsCsv(result.hits, lookup), 'text/csv'));
  };

  const ready = result !== null && ledger !== null && groups !== null;

  // On a small screen with the keyboard open these scroll with the list, which would have no room left otherwise.
  const { isTight } = useScreenKeyboard();
  const totals = result ? (
    <>
      <Text testID="search-summary" style={styles.summary}>
        {`${result.count} ${result.count === 1 ? 'transaction' : 'transactions'} · net ${formatMoney(result.netIqd, 'IQD', { withCode: true })}`}
      </Text>
      <View style={styles.exportRow}>
        <Button
          variant="dark"
          label="Export these results"
          disabled={busy || result.count === 0}
          onPress={exportResults}
        />
      </View>
      {error ? <Text style={styles.error}>{error}</Text> : null}
    </>
  ) : null;

  return (
    <KeyboardSpace style={styles.root}>
      {selection.isOn ? (
        <SelectionHeader selection={selection} />
      ) : (
        <ScreenHeader title="Search" onBack={() => router.back()} right={rows.length ? <SelectButton selection={selection} /> : null} />
      )}
      <TextInput
        testID="search-input"
        accessibilityLabel={SEARCH_LABEL}
        placeholder={SEARCH_LABEL}
        placeholderTextColor={theme.color.muted}
        value={query}
        onChangeText={setQuery}
        autoFocus={!fromRoute}
        autoCorrect={false}
        returnKeyType="search"
        style={styles.input}
      />
      {ready ? (
        <>
          <FilterBar
            filters={filters}
            onChange={setFilters}
            accounts={ledger.accounts}
            categories={ledger.categories}
            groups={groups}
            payees={ledger.payees}
            today={today}
          />
          {isTight ? null : totals}
          <FlatList
            testID="search-results"
            data={data}
            initialNumToRender={30}
            keyExtractor={(i) => (i.kind === 'day' ? `day:${i.date}` : i.item.tx.id)}
            keyboardShouldPersistTaps="handled"
            contentContainerStyle={styles.listContent}
            ListHeaderComponent={isTight && totals ? totals : undefined}
            ListEmptyComponent={<Text style={styles.empty}>No transactions match.</Text>}
            renderItem={({ item }) =>
              item.kind === 'day' ? (
                <Text accessibilityRole="header" style={styles.day}>
                  {dateLabel(item.date, today)}
                </Text>
              ) : (
                <RegisterRow
                  item={item.item}
                  {...choiceOf(selection, item.item.tx.id)}
                  onToggleCleared={() => toggle(item.item.tx)}
                  onPress={() => router.push(editHref(item.item.tx.id))}
                />
              )
            }
          />
          <ManyBar selection={selection} ledger={ledger} />
        </>
      ) : null}
    </KeyboardSpace>
  );
}

const styles = StyleSheet.create({
  root: { flex: 1, backgroundColor: theme.color.bg },
  input: {
    minHeight: 44,
    marginHorizontal: theme.space(4),
    paddingHorizontal: theme.space(3.5),
    borderRadius: theme.radius.sm,
    backgroundColor: theme.color.surface,
    fontFamily: theme.font.regular,
    fontSize: 15,
    color: theme.color.ink,
  },
  summary: {
    fontFamily: theme.font.semibold,
    fontSize: 13,
    color: theme.color.ink2,
    paddingHorizontal: theme.space(5),
    paddingBottom: theme.space(2),
    fontVariant: ['tabular-nums'],
  },
  exportRow: { paddingHorizontal: theme.space(4), paddingBottom: theme.space(2) },
  error: { fontFamily: theme.font.regular, fontSize: 13, color: theme.color.overFg, paddingHorizontal: theme.space(5), paddingBottom: theme.space(2) },
  day: {
    fontFamily: theme.font.semibold,
    fontSize: 12,
    letterSpacing: 0.72,
    color: theme.color.muted,
    paddingHorizontal: theme.space(5),
    paddingTop: theme.space(4),
    paddingBottom: theme.space(1.5),
  },
  listContent: { paddingBottom: theme.space(10) },
  empty: {
    fontFamily: theme.font.regular,
    fontSize: 14,
    color: theme.color.muted,
    textAlign: 'center',
    paddingVertical: theme.space(8),
  },
});
