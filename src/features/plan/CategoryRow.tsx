import React from 'react';
import { Pressable, StyleSheet, Text, View } from 'react-native';
import { formatMoney } from '../../domain/money';
import { CategoryBadge, Pill, pillStatus } from '../../ui/components';
import { theme } from '../../ui/theme';

export type PlanRow = {
  id: string;
  name: string;
  available: number;
  needed: number;
  /** 0..1, present only when the category has a target. */
  progress: number | null;
  subtitle: string | null;
  /**
   * Money owed rows only: what the person still owes (IQD, −Σ all-time activity), else null.
   * Such a row shows "owes you X" / "settled" in neutral ink instead of an available pill.
   */
  owed: number | null;
  icon: string | null;
  color: string | null;
  groupName: string | null;
};

export const owedText = (owed: number) => (owed > 0 ? `owes you ${formatMoney(owed, 'IQD')}` : 'settled');

export function CategoryRow({
  row,
  first,
  last,
  onPress,
}: {
  row: PlanRow;
  first: boolean;
  last: boolean;
  onPress: () => void;
}) {
  const amount = formatMoney(row.available, 'IQD');
  const owed = row.owed !== null ? owedText(row.owed) : null;
  return (
    <Pressable
      accessibilityRole="button"
      accessibilityLabel={owed ? `${row.name}, ${owed}` : `${row.name}, available ${amount}`}
      onPress={onPress}
      style={[styles.row, first && styles.first, last && styles.last, !last && styles.divider]}
    >
      <CategoryBadge icon={row.icon} color={row.color} size={32} name={row.name} groupName={row.groupName} />
      <View style={styles.left}>
        <Text style={styles.name}>{row.name}</Text>
        {row.progress !== null ? (
          <View style={styles.track}>
            <View style={[styles.fill, { width: `${Math.round(row.progress * 100)}%` }]} />
          </View>
        ) : null}
        {row.subtitle ? <Text style={styles.subtitle}>{row.subtitle}</Text> : null}
      </View>
      {owed ? (
        <Text style={styles.owed}>{owed}</Text>
      ) : (
        <Pill status={pillStatus(row.available, row.needed)}>{amount}</Pill>
      )}
    </Pressable>
  );
}

const styles = StyleSheet.create({
  row: {
    minHeight: 56,
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    gap: theme.space(3),
    paddingHorizontal: theme.space(3.5),
    paddingVertical: theme.space(3),
    backgroundColor: theme.color.surface,
    marginHorizontal: theme.space(4),
  },
  first: { borderTopLeftRadius: theme.radius.md, borderTopRightRadius: theme.radius.md },
  last: { borderBottomLeftRadius: theme.radius.md, borderBottomRightRadius: theme.radius.md },
  divider: { borderBottomWidth: 1, borderBottomColor: theme.color.line },
  left: { flex: 1 },
  name: { fontFamily: theme.font.regular, fontSize: 15, color: theme.color.ink },
  track: {
    width: 120,
    height: 4,
    borderRadius: 2,
    backgroundColor: theme.color.line,
    marginTop: theme.space(1.5),
  },
  fill: { height: 4, borderRadius: 2, backgroundColor: theme.color.accent },
  owed: { fontFamily: theme.font.medium, fontSize: 14, color: theme.color.ink2, fontVariant: ['tabular-nums'] },
  subtitle: { fontFamily: theme.font.regular, fontSize: 12, color: theme.color.muted, marginTop: 2 },
});
