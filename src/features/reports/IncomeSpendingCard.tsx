import React, { useMemo } from 'react';
import { StyleSheet, Text, View } from 'react-native';
import { formatMoney } from '../../domain/money';
import { incomeVsSpending, type ReportInput } from '../../domain/reports';
import { theme } from '../../ui/theme';

const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
const BAR_MAX = 96;

export function IncomeSpendingCard({ input, month }: { input: ReportInput; month: string }) {
  const r = useMemo(() => incomeVsSpending(input, month, 6), [input, month]);
  const max = Math.max(0, ...r.months.flatMap((m) => [m.income, m.spending]));
  const h = (v: number) => (max === 0 ? 0 : Math.round((v / max) * BAR_MAX));
  const saved = r.difference >= 0;

  return (
    <View style={styles.card}>
      <Text style={styles.title}>Income vs spending</Text>
      <View style={styles.chart}>
        {r.months.map((m) => (
          <View key={m.month} style={styles.col}>
            <View style={styles.pair}>
              <View testID={`ivs-income-${m.month}`} style={[styles.bar, { height: h(m.income), backgroundColor: theme.color.accent }]} />
              <View testID={`ivs-spending-${m.month}`} style={[styles.bar, { height: h(m.spending), backgroundColor: theme.color.ink }]} />
            </View>
            <Text style={styles.label}>{MONTHS[Number(m.month.slice(5, 7)) - 1]}</Text>
          </View>
        ))}
      </View>
      <SummaryRow label="Average income" value={r.avgIncome} />
      <SummaryRow label="Average spending" value={r.avgSpending} />
      <SummaryRow label={saved ? 'Saved' : 'Overspent'} value={saved ? r.difference : -r.difference} />
    </View>
  );
}

function SummaryRow({ label, value }: { label: string; value: number }) {
  return (
    <View style={styles.summary}>
      <Text style={styles.summaryLabel}>{label}</Text>
      <Text style={styles.summaryValue}>{formatMoney(value, 'IQD')}</Text>
    </View>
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
  chart: { flexDirection: 'row', justifyContent: 'space-between', alignItems: 'flex-end', paddingTop: theme.space(2) },
  col: { flex: 1, alignItems: 'center', gap: theme.space(1) },
  pair: { flexDirection: 'row', alignItems: 'flex-end', gap: 3, height: BAR_MAX },
  bar: { width: 12, borderTopLeftRadius: 3, borderTopRightRadius: 3 },
  label: { fontFamily: theme.font.regular, fontSize: 13, color: theme.color.muted },
  summary: { flexDirection: 'row', justifyContent: 'space-between', minHeight: 28, alignItems: 'center' },
  summaryLabel: { fontFamily: theme.font.regular, fontSize: 15, color: theme.color.ink2 },
  summaryValue: { fontFamily: theme.font.semibold, fontSize: 15, color: theme.color.ink },
});
