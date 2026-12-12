import React, { useMemo } from 'react';
import { Pressable, StyleSheet, Text, View } from 'react-native';
import { formatMoney } from '../../domain/money';
import { moneyPicture, netWorthSeries, type ReportInput } from '../../domain/reports';
import { theme } from '../../ui/theme';

const BAR_MAX = 64;
const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
const monthName = (m: string) => `${MONTHS[Number(m.slice(5, 7)) - 1]} ${m.slice(0, 4)}`;

/** `month` must be the current month: the figure is its money picture, the bars end at the same month. */
export function NetWorthCard({ input, month, onOpen }: { input: ReportInput; month: string; onOpen: () => void }) {
  const netWorth = useMemo(() => moneyPicture(input, month).netWorth, [input, month]);
  const series = useMemo(() => netWorthSeries(input, month, 12), [input, month]);
  const max = Math.max(0, ...series.map((s) => Math.abs(s.value)));

  return (
    <Pressable
      accessibilityRole="button"
      accessibilityLabel={`Net worth, ${formatMoney(netWorth, 'IQD')}`}
      onPress={onOpen}
      style={styles.card}
    >
      <Text style={styles.title}>Net worth</Text>
      <Text testID="net-worth" style={styles.figure}>
        {formatMoney(netWorth, 'IQD', { withCode: true })}
      </Text>
      <View
        accessible
        accessibilityLabel={
          series.length
            ? `Net worth by month, from ${formatMoney(series[0].value, 'IQD')} in ${monthName(series[0].month)} to ${formatMoney(series[series.length - 1].value, 'IQD')} in ${monthName(series[series.length - 1].month)}`
            : undefined
        }
        style={styles.chart}
      >
        {series.map((s) => (
          <View
            key={s.month}
            testID={`nw-bar-${s.month}`}
            style={[
              styles.bar,
              {
                height: max === 0 ? 0 : Math.round((Math.abs(s.value) / max) * BAR_MAX),
                backgroundColor: s.value >= 0 ? theme.color.accent : theme.color.overFg,
              },
            ]}
          />
        ))}
      </View>
      <Text style={styles.link}>See where it is ›</Text>
    </Pressable>
  );
}

const styles = StyleSheet.create({
  card: {
    backgroundColor: theme.color.surface,
    borderRadius: theme.radius.md,
    borderWidth: 1,
    borderColor: theme.color.line,
    padding: theme.space(4),
    gap: theme.space(2),
  },
  title: { fontFamily: theme.font.semibold, fontSize: 15, color: theme.color.ink2 },
  figure: { fontFamily: theme.font.bold, fontSize: 24, color: theme.color.ink },
  chart: { flexDirection: 'row', alignItems: 'flex-end', gap: 4, height: BAR_MAX },
  bar: { flex: 1, borderRadius: 3 },
  link: { fontFamily: theme.font.semibold, fontSize: 14, color: theme.color.accent },
});
