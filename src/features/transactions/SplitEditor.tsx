import Feather from '@expo/vector-icons/Feather';
import React, { useState } from 'react';
import { Pressable, ScrollView, StyleSheet, Text, TextInput, View } from 'react-native';
import type { CurrencyCode } from '../../domain/currency';
import { formatMoney, parseAmount } from '../../domain/money';
import { Button, Sheet } from '../../ui/components';
import { theme } from '../../ui/theme';
import { CategoryList, type CategoryListProps } from './CategoryPicker';
import { categoryName } from './useQuickAddDefaults';

/** One split row as typed: a category and a positive amount in the account's currency. */
export type SplitDraft = { categoryId: string | null; text: string };

/** Remaining = total − Σ splits; valid with ≥ 2 rows, all categorised, positive, and nothing remaining. */
export function checkSplits(splits: SplitDraft[], total: number, currency: CurrencyCode) {
  const amounts = splits.map((s) => parseAmount(s.text, currency) ?? 0);
  const remaining = total - amounts.reduce((a, b) => a + b, 0);
  const valid =
    splits.length >= 2 && remaining === 0 && splits.every((s, i) => s.categoryId !== null && amounts[i] > 0);
  return { remaining, valid, parts: splits.map((s, i) => ({ categoryId: s.categoryId ?? '', amount: amounts[i] })) };
}

export function SplitEditor({
  splits,
  onChange,
  total,
  currency,
  onUnsplit,
  onClose,
  ...lists
}: Omit<CategoryListProps, 'onPick' | 'selectedId'> & {
  splits: SplitDraft[];
  onChange: (s: SplitDraft[]) => void;
  total: number;
  currency: CurrencyCode;
  /** Absent when the transaction must stay a split (editing an existing split). */
  onUnsplit?: () => void;
  onClose: () => void;
}) {
  const [picking, setPicking] = useState<number | null>(null);
  const { remaining } = checkSplits(splits, total, currency);
  const set = (i: number, patch: Partial<SplitDraft>) => onChange(splits.map((s, j) => (j === i ? { ...s, ...patch } : s)));
  const name = (id: string | null) => {
    const c = id ? lists.categories.find((x) => x.id === id) : undefined;
    return c ? categoryName(c) : 'Choose category';
  };
  return (
    <Sheet visible onClose={onClose}>
      <View testID="split-editor">
        {picking !== null ? (
          <CategoryList
            {...lists}
            selectedId={splits[picking].categoryId}
            onPick={(id) => {
              set(picking, { categoryId: id });
              setPicking(null);
            }}
          />
        ) : (
          <>
            <Text style={styles.title}>Split</Text>
            <ScrollView style={styles.list} keyboardShouldPersistTaps="handled" nestedScrollEnabled>
              {splits.map((s, i) => (
                <View key={i} style={styles.row}>
                  <Pressable
                    accessibilityRole="button"
                    accessibilityLabel={`Split ${i + 1} category`}
                    onPress={() => setPicking(i)}
                    style={styles.category}
                  >
                    <Text style={[styles.categoryText, !s.categoryId && styles.muted]} numberOfLines={1}>
                      {name(s.categoryId)}
                    </Text>
                  </Pressable>
                  <TextInput
                    accessibilityLabel={`Split ${i + 1} amount`}
                    value={s.text}
                    onChangeText={(text) => set(i, { text })}
                    keyboardType="decimal-pad"
                    placeholder="0"
                    placeholderTextColor={theme.color.muted}
                    style={styles.amount}
                  />
                  {splits.length > 2 ? (
                    <Pressable
                      accessibilityRole="button"
                      accessibilityLabel={`Remove split ${i + 1}`}
                      onPress={() => onChange(splits.filter((_, j) => j !== i))}
                      style={styles.remove}
                    >
                      <Feather name="x" size={18} color={theme.color.muted} />
                    </Pressable>
                  ) : null}
                </View>
              ))}
            </ScrollView>
            <Text style={[styles.remaining, remaining !== 0 && styles.off]}>{`Remaining ${formatMoney(remaining, currency)}`}</Text>
            <View style={styles.actions}>
              <Button variant="chip" label="Add split" onPress={() => onChange([...splits, { categoryId: null, text: '' }])} />
              {onUnsplit ? <Button variant="ghost" label="Don't split" onPress={onUnsplit} /> : null}
              <Button label="Done" onPress={onClose} />
            </View>
          </>
        )}
      </View>
    </Sheet>
  );
}

const styles = StyleSheet.create({
  title: { fontFamily: theme.font.semibold, fontSize: 18, color: theme.color.ink, marginBottom: theme.space(2) },
  list: { maxHeight: 320 },
  row: { flexDirection: 'row', alignItems: 'center', gap: theme.space(2), marginBottom: theme.space(2) },
  category: {
    flex: 1,
    minHeight: 44,
    justifyContent: 'center',
    paddingHorizontal: theme.space(3),
    borderRadius: theme.radius.sm,
    backgroundColor: theme.color.chip,
  },
  categoryText: { fontFamily: theme.font.medium, fontSize: 14, color: theme.color.ink },
  muted: { color: theme.color.muted },
  amount: {
    width: 120,
    minHeight: 44,
    paddingHorizontal: theme.space(3),
    borderRadius: theme.radius.sm,
    borderWidth: 1,
    borderColor: theme.color.line,
    textAlign: 'right',
    fontFamily: theme.font.semibold,
    fontSize: 15,
    color: theme.color.ink,
    fontVariant: ['tabular-nums'],
  },
  remove: { width: 44, height: 44, alignItems: 'center', justifyContent: 'center' },
  remaining: { fontFamily: theme.font.semibold, fontSize: 14, color: theme.color.fundedFg, marginTop: theme.space(1), fontVariant: ['tabular-nums'] },
  off: { color: theme.color.overFg },
  actions: { gap: theme.space(2), marginTop: theme.space(3) },
});
