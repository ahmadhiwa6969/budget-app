import React, { useState } from 'react';
import { Pressable, ScrollView, StyleSheet, Text, TextInput, View } from 'react-native';
import type { CategoryMonth } from '../../domain/budget';
import { formatMoney } from '../../domain/money';
import { today } from '../../data/serviceUtils';
import type { Category, CategoryGroup, Transaction } from '../../domain/types';
import { CategoryBadge, Sheet, useSheetContentMax } from '../../ui/components';
import { theme } from '../../ui/theme';
import { mostUsedCategories } from './mostUsedCategories';
import { categoryName } from './useQuickAddDefaults';

export type CategoryListProps = {
  categories: Category[];
  groups: CategoryGroup[];
  /** Offer a "Ready to Assign" tile first (income, borrowed money, Set balance). */
  allowReadyToAssign?: boolean;
  /** This month's figures, for "X left". */
  budgetRows?: Record<string, CategoryMonth>;
  /** Recent transactions, for the most-used row. */
  transactions?: Transaction[];
  /** Today (YYYY-MM-DD) for the most-used window. */
  now?: string;
  /** Rank the most-used row by inflows (income), not expenses. */
  inflow?: boolean;
  selectedId?: string | null;
  onPick: (id: string) => void;
};

/** Two-level picker: most used + group tiles, then a group's categories. Search gives a flat list. */
export function CategoryList({
  categories,
  groups,
  allowReadyToAssign,
  budgetRows,
  transactions,
  now,
  inflow,
  selectedId,
  onPick,
}: CategoryListProps) {
  const [openId, setOpenId] = useState<string | null>(null);
  const [search, setSearch] = useState('');
  const maxHeight = useSheetContentMax();
  const live = categories.filter((c) => !c.deleted);
  const rta = allowReadyToAssign ? live.find((c) => c.systemKey === 'rta') : undefined;
  const pickable = (c: Category) => !c.hidden && c.systemKey !== 'rta' && c.systemKey !== 'fx_rate_change';
  const sections = groups
    .filter((g) => !g.deleted && !g.hidden)
    .sort((a, b) => a.sort - b.sort)
    .map((g) => ({ group: g, items: live.filter((c) => c.groupId === g.id && pickable(c)).sort((a, b) => a.sort - b.sort) }))
    .filter((s) => s.items.length > 0);
  const groupName = (c: Category) => groups.find((g) => g.id === c.groupId)?.name ?? null;
  const offered = new Set(sections.flatMap((s) => s.items.map((c) => c.id)));
  const mostUsed = transactions ? mostUsedCategories(transactions, categories, now ?? today(), 100, inflow).filter((c) => offered.has(c.id)).slice(0, 4) : [];

  const badge = (c: Category, size: 32 | 44) => (
    <CategoryBadge icon={c.icon} color={c.color} size={size} name={c.name} groupName={groupName(c)} />
  );
  const row = (c: Category) => {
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
        {badge(c, 32)}
        <Text style={styles.name}>{categoryName(c)}</Text>
        {available !== undefined ? (
          <Text style={[styles.left, available < 0 && styles.over]}>{`${formatMoney(available, 'IQD')} left`}</Text>
        ) : null}
      </Pressable>
    );
  };
  const tile = (key: string, label: string, art: React.ReactNode, onPress: () => void) => (
    <Pressable key={key} accessibilityRole="button" accessibilityLabel={label} onPress={onPress} style={styles.tile}>
      {art}
      <Text style={styles.tileLabel} numberOfLines={2}>
        {label}
      </Text>
    </Pressable>
  );

  const query = search.trim().toLowerCase();
  const open = openId ? sections.find((s) => s.group.id === openId) : undefined;
  let body: React.ReactNode;
  if (query) {
    const flat = [...(rta ? [rta] : []), ...sections.flatMap((s) => s.items)].filter((c) => categoryName(c).toLowerCase().includes(query));
    body = flat.length ? flat.map(row) : <Text style={styles.empty}>No matching categories</Text>;
  } else if (open) {
    body = (
      <>
        <Pressable accessibilityRole="button" accessibilityLabel="Back" onPress={() => setOpenId(null)} style={styles.back}>
          <Text style={styles.backText}>{`‹ ${open.group.name}`}</Text>
        </Pressable>
        {open.items.map(row)}
      </>
    );
  } else {
    body = (
      <>
        {mostUsed.length > 0 ? (
          <View>
            <Text style={styles.group}>Most used</Text>
            <View style={styles.tiles}>{mostUsed.map((c) => tile(`mu-${c.id}`, categoryName(c), badge(c, 44), () => onPick(c.id)))}</View>
          </View>
        ) : null}
        <Text style={styles.group}>Groups</Text>
        <View style={styles.tiles}>
          {rta ? tile(rta.id, categoryName(rta), badge(rta, 44), () => onPick(rta.id)) : null}
          {sections.map((s) => tile(s.group.id, s.group.name, badge(s.items[0], 44), () => setOpenId(s.group.id)))}
        </View>
      </>
    );
  }
  return (
    <View testID="category-list" style={{ maxHeight }}>
      <TextInput
        accessibilityLabel="Search categories"
        placeholder="Search"
        placeholderTextColor={theme.color.muted}
        value={search}
        onChangeText={setSearch}
        style={styles.search}
      />
      <ScrollView style={styles.list} keyboardShouldPersistTaps="handled" nestedScrollEnabled>
        {body}
      </ScrollView>
    </View>
  );
}

export function CategoryPicker({ onClose, title = 'Category', note, ...props }: CategoryListProps & { onClose: () => void; title?: string; note?: React.ReactNode }) {
  return (
    <Sheet visible onClose={onClose}>
      <View testID="category-picker">
        <Text style={styles.title}>{title}</Text>
        {note}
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
    gap: theme.space(3),
    paddingHorizontal: theme.space(3),
    borderRadius: theme.radius.sm,
  },
  tiles: { flexDirection: 'row', flexWrap: 'wrap' },
  tile: { width: '33.33%', minHeight: 44, alignItems: 'center', paddingVertical: theme.space(2), paddingHorizontal: theme.space(1) },
  tileLabel: { fontFamily: theme.font.medium, fontSize: 13, color: theme.color.ink, textAlign: 'center', marginTop: theme.space(1) },
  back: { minHeight: 44, justifyContent: 'center', paddingHorizontal: theme.space(3) },
  backText: { fontFamily: theme.font.semibold, fontSize: 15, color: theme.color.accent },
  empty: { fontFamily: theme.font.regular, fontSize: 14, color: theme.color.muted, padding: theme.space(3) },
  search: {
    minHeight: 44,
    borderRadius: theme.radius.sm,
    backgroundColor: theme.color.chip,
    paddingHorizontal: theme.space(3),
    fontFamily: theme.font.regular,
    fontSize: 15,
    color: theme.color.ink,
    marginBottom: theme.space(2),
  },
  selected: { backgroundColor: theme.color.chip },
  name: { flex: 1, fontFamily: theme.font.medium, fontSize: 15, color: theme.color.ink },
  left: { fontFamily: theme.font.regular, fontSize: 13, color: theme.color.muted, fontVariant: ['tabular-nums'] },
  over: { color: theme.color.overFg },
});
