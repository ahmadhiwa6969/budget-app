import React from 'react';
import { Pressable, StyleSheet, Text, View } from 'react-native';
import { formatMoney } from '../../domain/money';
import { Pill, pillStatus } from '../../ui/components';
import { theme } from '../../ui/theme';

export type PlanRow = {
  id: string;
  name: string;
  available: number;
  needed: number;
  /** 0..1, present only when the category has a target. */
  progress: number | null;
  subtitle: string | null;
};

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
  return (
    <Pressable
      accessibilityRole="button"
      accessibilityLabel={`${row.name}, available ${amount}`}
      onPress={onPress}
      style={[styles.row, first && styles.first, last && styles.last, !last && styles.divider]}
    >
      <View style={styles.left}>
        <Text style={styles.name}>{row.name}</Text>
        {row.progress !== null ? (
          <View style={styles.track}>
            <View style={[styles.fill, { width: `${Math.round(row.progress * 100)}%` }]} />
          </View>
        ) : null}
        {row.subtitle ? <Text style={styles.subtitle}>{row.subtitle}</Text> : null}
      </View>
      <Pill status={pillStatus(row.available, row.needed)}>{amount}</Pill>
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
  subtitle: { fontFamily: theme.font.regular, fontSize: 12, color: theme.color.muted, marginTop: 2 },
});
