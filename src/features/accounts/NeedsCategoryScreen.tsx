import Feather from '@expo/vector-icons/Feather';
import { useRouter } from 'expo-router';
import React, { useMemo } from 'react';
import { FlatList, Pressable, StyleSheet, Text, View } from 'react-native';
import { monthLabel } from '../../domain/forecast';
import { Chip } from '../../ui/components';
import { theme } from '../../ui/theme';
import type { Subtransaction } from '../../domain/types';
import { ManyBar } from '../many/ManyBar';
import { SelectButton, SelectionHeader } from '../many/SelectionHeader';
import { choiceOf, useSelection } from '../many/useSelection';
import { useRows } from '../shared/useRows';
import { needsCategoryItems } from './balances';
import { editHref, useToggleCleared } from './registerActions';
import { RegisterRow } from './RegisterRow';
import { useLedger } from './useLedger';

/** The "Needs a category" link of the Plan, and of a month's review: uncategorised rows across all on-budget accounts. */
export function NeedsCategoryScreen({ month }: { month?: string }) {
  const router = useRouter();
  const ledger = useLedger();
  const subtransactions = useRows<Subtransaction>('subtransactions');
  const toggle = useToggleCleared();
  const items = useMemo(
    () =>
      ledger && subtransactions
        ? needsCategoryItems({ ...ledger, subtransactions }).filter((i) => month === undefined || i.tx.date.startsWith(month))
        : null,
    [ledger, subtransactions, month],
  );
  const rows = useMemo(() => items && items.map((i) => i.tx), [items]);
  const selection = useSelection(rows);
  return (
    <View style={styles.root}>
      {selection.isOn ? (
        <SelectionHeader selection={selection} />
      ) : (
        <View style={styles.header}>
          <Pressable
            accessibilityRole="button"
            accessibilityLabel="All accounts"
            style={styles.back}
            onPress={() => router.setParams({ filter: undefined, month: undefined })}
          >
            <Feather name="chevron-left" size={26} color={theme.color.ink2} />
          </Pressable>
          <Text accessibilityRole="header" style={styles.title}>
            Needs a category
          </Text>
          {items?.length ? <SelectButton selection={selection} /> : null}
        </View>
      )}
      {month === undefined ? null : (
        <View style={styles.month}>
          <Text style={styles.monthName}>{monthLabel(month)}</Text>
          <Chip label="Show all months" onPress={() => router.setParams({ month: undefined })} />
        </View>
      )}
      {items ? (
        <FlatList
          data={items}
          keyExtractor={(i) => i.tx.id}
          contentContainerStyle={styles.listContent}
          ListEmptyComponent={<Text style={styles.empty}>Everything has a category.</Text>}
          renderItem={({ item }) => (
            <RegisterRow
              item={item}
              {...choiceOf(selection, item.tx.id)}
              onToggleCleared={() => toggle(item.tx)}
              onPress={() => router.push(editHref(item.tx.id))}
            />
          )}
        />
      ) : null}
      {ledger ? <ManyBar selection={selection} ledger={ledger} /> : null}
    </View>
  );
}

const styles = StyleSheet.create({
  root: { flex: 1, backgroundColor: theme.color.bg },
  header: {
    flexDirection: 'row',
    alignItems: 'center',
    paddingHorizontal: theme.space(2),
    paddingTop: theme.space(5),
    paddingBottom: theme.space(1),
  },
  back: { width: 44, height: 44, alignItems: 'center', justifyContent: 'center' },
  title: { flex: 1, fontFamily: theme.font.semibold, fontSize: 20, color: theme.color.ink, marginLeft: theme.space(1) },
  month: { flexDirection: 'row', alignItems: 'center', gap: theme.space(3), paddingHorizontal: theme.space(4), paddingBottom: theme.space(3) },
  monthName: { flex: 1, fontFamily: theme.font.medium, fontSize: 15, color: theme.color.ink2 },
  listContent: { paddingBottom: theme.space(10) },
  empty: {
    fontFamily: theme.font.regular,
    fontSize: 14,
    color: theme.color.muted,
    textAlign: 'center',
    paddingVertical: theme.space(8),
  },
});
