import Feather from '@expo/vector-icons/Feather';
import React, { useState } from 'react';
import { Pressable, ScrollView, StyleSheet, Text, View } from 'react-native';
import { DATE_PRESETS, type CategoryFilter, type DatePreset, type SearchFilters } from '../../domain/search';
import type { Account, Category, CategoryGroup } from '../../domain/types';
import { Button, Chip, Sheet } from '../../ui/components';
import { theme } from '../../ui/theme';
import { CategoryList } from '../transactions/CategoryPicker';
import { DatePickerSheet } from '../transactions/DatePickerSheet';

/** A full-width option with a check mark when chosen. */
function OptionRow({
  label,
  selected,
  role = 'button',
  onPress,
}: {
  label: string;
  selected: boolean;
  role?: 'button' | 'checkbox';
  onPress: () => void;
}) {
  return (
    <Pressable
      accessibilityRole={role}
      accessibilityLabel={label}
      accessibilityState={role === 'checkbox' ? { checked: selected } : { selected }}
      onPress={onPress}
      style={styles.option}
    >
      <Text style={[styles.optionText, selected && styles.optionTextSelected]} numberOfLines={1}>
        {label}
      </Text>
      {selected ? <Feather name="check" size={18} color={theme.color.accent} /> : null}
    </Pressable>
  );
}

/** The six date presets; `Custom` asks for From, then To, with the calendar. */
export function DateSheet({
  filters,
  today,
  onPreset,
  onCustom,
  onClose,
}: {
  filters: SearchFilters;
  today: string;
  onPreset: (p: Exclude<DatePreset, 'custom'>) => void;
  onCustom: (from: string, to: string) => void;
  onClose: () => void;
}) {
  const [step, setStep] = useState<'presets' | 'from' | 'to'>('presets');
  const [from, setFrom] = useState(filters.from ?? today);
  if (step === 'from')
    return (
      <DatePickerSheet
        title="From"
        date={from}
        onPick={(d) => {
          setFrom(d);
          setStep('to');
        }}
        onClose={onClose}
      />
    );
  if (step === 'to')
    return (
      <DatePickerSheet
        title="To"
        date={filters.to !== null && filters.to >= from ? filters.to : from}
        onPick={(d) => (d < from ? onCustom(d, from) : onCustom(from, d))}
        onClose={onClose}
      />
    );
  return (
    <Sheet visible onClose={onClose}>
      <View testID="date-filter-sheet">
        <Text accessibilityRole="header" style={styles.title}>
          Date
        </Text>
        {DATE_PRESETS.map((p) => (
          <OptionRow
            key={p.key}
            label={p.label}
            selected={filters.date === p.key}
            onPress={() => (p.key === 'custom' ? setStep('from') : onPreset(p.key))}
          />
        ))}
      </View>
    </Sheet>
  );
}

/** Pick any number of accounts; none means all. */
export function AccountsSheet({
  accounts,
  selected,
  onChange,
  onClose,
}: {
  accounts: Account[];
  selected: string[];
  onChange: (ids: string[]) => void;
  onClose: () => void;
}) {
  const list = accounts
    .filter((a) => !a.deleted)
    .sort((a, b) => Number(a.closed) - Number(b.closed) || a.sort - b.sort || (a.id < b.id ? -1 : 1));
  const chosen = new Set(selected);
  const toggle = (id: string) => onChange(chosen.has(id) ? selected.filter((x) => x !== id) : [...selected, id]);
  return (
    <Sheet visible onClose={onClose}>
      <View testID="accounts-filter-sheet">
        <Text accessibilityRole="header" style={styles.title}>
          Accounts
        </Text>
        <ScrollView style={styles.list} keyboardShouldPersistTaps="handled" nestedScrollEnabled>
          <OptionRow label="All accounts" selected={selected.length === 0} onPress={() => onChange([])} />
          {list.map((a) => (
            <OptionRow
              key={a.id}
              role="checkbox"
              label={a.closed ? `${a.name} (closed)` : a.name}
              selected={chosen.has(a.id)}
              onPress={() => toggle(a.id)}
            />
          ))}
        </ScrollView>
        <View style={styles.done}>
          <Button variant="dark" label="Done" onPress={onClose} />
        </View>
      </View>
    </Sheet>
  );
}

/** One category (from the usual picker) or a whole group. */
export function CategorySheet({
  categories,
  groups,
  selected,
  onPick,
  onClose,
}: {
  categories: Category[];
  groups: CategoryGroup[];
  selected: CategoryFilter | null;
  onPick: (f: CategoryFilter | null) => void;
  onClose: () => void;
}) {
  const hasUserCategories = (g: CategoryGroup) =>
    categories.some((c) => !c.deleted && c.groupId === g.id && c.systemKey === null);
  const groupList = groups.filter((g) => !g.deleted && !g.hidden && hasUserCategories(g)).sort((a, b) => a.sort - b.sort);
  return (
    <Sheet visible onClose={onClose}>
      <View testID="category-filter-sheet">
        <Text accessibilityRole="header" style={styles.title}>
          Category
        </Text>
        <OptionRow label="Any category" selected={selected === null} onPress={() => onPick(null)} />
        <Text style={styles.section}>Whole group</Text>
        <View style={styles.chips}>
          {groupList.map((g) => (
            <Chip
              key={g.id}
              label={g.name}
              accessibilityLabel={`Whole group ${g.name}`}
              selected={selected?.kind === 'group' && selected.id === g.id}
              onPress={() => onPick({ kind: 'group', id: g.id })}
            />
          ))}
        </View>
        <Text style={styles.section}>One category</Text>
        <CategoryList
          categories={categories}
          groups={groups}
          allowReadyToAssign
          selectedId={selected?.kind === 'category' ? selected.id : null}
          onPick={(id) => onPick({ kind: 'category', id })}
        />
      </View>
    </Sheet>
  );
}

const styles = StyleSheet.create({
  title: { fontFamily: theme.font.semibold, fontSize: 18, color: theme.color.ink, marginBottom: theme.space(2) },
  section: {
    fontFamily: theme.font.semibold,
    fontSize: 12,
    color: theme.color.muted,
    textTransform: 'uppercase',
    marginTop: theme.space(3),
    marginBottom: theme.space(1),
  },
  option: {
    minHeight: 48,
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    gap: theme.space(3),
    paddingHorizontal: theme.space(3),
    borderBottomWidth: StyleSheet.hairlineWidth,
    borderBottomColor: theme.color.line,
  },
  optionText: { flexShrink: 1, fontFamily: theme.font.medium, fontSize: 15, color: theme.color.ink },
  optionTextSelected: { fontFamily: theme.font.semibold },
  list: { maxHeight: 420 },
  chips: { flexDirection: 'row', flexWrap: 'wrap', gap: theme.space(2) },
  done: { marginTop: theme.space(3) },
});
