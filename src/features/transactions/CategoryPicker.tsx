import React from 'react';
import { Pressable, ScrollView, StyleSheet, Text, View } from 'react-native';
import type { CategoryMonth } from '../../domain/budget';
import { formatMoney } from '../../domain/money';
import type { Category, CategoryGroup } from '../../domain/types';
import { Sheet } from '../../ui/components';
import { theme } from '../../ui/theme';
import { categoryName } from './useQuickAddDefaults';

export type CategoryListProps = {
  categories: Category[];
  groups: CategoryGroup[];
  /** Offer Ready to Assign first (income, borrowed money). */
  includeRta?: boolean;
  /** This month's figures, for "X left". */
  budgetRows?: Record<string, CategoryMonth>;
  selectedId?: string | null;
  onPick: (id: string) => void;
};

/** Visible categories by group (no Rate change; Ready to Assign only when asked). */
export function CategoryList({ categories, groups, includeRta, budgetRows, selectedId, onPick }: CategoryListProps) {
  const live = categories.filter((c) => !c.deleted);
  const rta = includeRta ? live.find((c) => c.systemKey === 'rta') : undefined;
  const sections = groups
    .filter((g) => !g.deleted && !g.hidden)
    .sort((a, b) => a.sort - b.sort)
    .map((g) => ({
      group: g,
      items: live.filter((c) => c.groupId === g.id && !c.hidden && c.systemKey !== 'rta' && c.systemKey !== 'fx_rate_change').sort((a, b) => a.sort - b.sort),
    }))
    .filter((s) => s.items.length > 0);
  const item = (c: Category) => {
    const available = c.systemKey === 'rta' ? undefined : budgetRows?.[c.id]?.available;
    return (
      <Pressable
        key={c.id}
        accessibilityRole="button"
        accessibilityLabel={categoryName(c)}
        accessibilityState={{ selected: c.id === selectedId }}
        onPress={() => onPick(c.id)}
        style={[styles.item, c.id === selectedId && styles.selected]}
      >
        <Text style={styles.name}>{categoryName(c)}</Text>
        {available !== undefined ? (
          <Text style={[styles.left, available < 0 && styles.over]}>{`${formatMoney(available, 'IQD')} left`}</Text>
        ) : null}
      </Pressable>
    );
  };
  return (
    <ScrollView style={styles.list} keyboardShouldPersistTaps="handled">
      {rta ? item(rta) : null}
      {sections.map((s) => (
        <View key={s.group.id}>
          <Text style={styles.group}>{s.group.name}</Text>
          {s.items.map(item)}
        </View>
      ))}
    </ScrollView>
  );
}

export function CategoryPicker({ onClose, ...props }: CategoryListProps & { onClose: () => void }) {
  return (
    <Sheet visible onClose={onClose}>
      <View testID="category-picker">
        <Text style={styles.title}>Category</Text>
        <CategoryList {...props} />
      </View>
    </Sheet>
  );
}

const styles = StyleSheet.create({
  title: { fontFamily: theme.font.semibold, fontSize: 18, color: theme.color.ink, marginBottom: theme.space(2) },
  list: { maxHeight: 420 },
  group: {
    fontFamily: theme.font.semibold,
    fontSize: 12,
    color: theme.color.muted,
    textTransform: 'uppercase',
    marginTop: theme.space(3),
    marginBottom: theme.space(1),
  },
  item: {
    minHeight: 44,
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    paddingHorizontal: theme.space(3),
    borderRadius: theme.radius.sm,
  },
  selected: { backgroundColor: theme.color.chip },
  name: { fontFamily: theme.font.medium, fontSize: 15, color: theme.color.ink },
  left: { fontFamily: theme.font.regular, fontSize: 13, color: theme.color.muted, fontVariant: ['tabular-nums'] },
  over: { color: theme.color.overFg },
});
