import { useRouter } from 'expo-router';
import React, { useMemo } from 'react';
import { Pressable, StyleSheet, Text, View } from 'react-native';
import { today } from '../../data/serviceUtils';
import { formatMoney } from '../../domain/money';
import { periodRange, spendingByPayee, type Period, type ReportInput } from '../../domain/reports';
import type { Payee } from '../../domain/types';
import { theme } from '../../ui/theme';
import { searchHref } from '../search/SearchScreen';
import { BarRow } from './BarRow';

const lastDayOf = (month: string) =>
  `${month}-${String(new Date(Date.UTC(Number(month.slice(0, 4)), Number(month.slice(5, 7)), 0)).getUTCDate()).padStart(2, '0')}`;

/** Top payees by spending in the report period; tapping one opens Search for that payee and period. */
export function PayeeCard({ input, payees, period }: { input: ReportInput; payees: Payee[]; period: Period }) {
  const router = useRouter();
  const { report, from, to } = useMemo(() => {
    const range = periodRange(period, today().slice(0, 7));
    return { report: spendingByPayee(input, payees, range.from, range.to), from: `${range.from}-01`, to: lastDayOf(range.to) };
  }, [input, payees, period]);
  const max = report.payees[0]?.amount ?? 0;

  return (
    <View testID="payee-card" style={styles.card}>
      <Text style={styles.title}>Spending by payee</Text>
      {report.payees.length === 0 && report.noPayee === 0 ? (
        <Text style={styles.empty}>No spending in this period.</Text>
      ) : null}
      {report.payees.map((p) => {
        const amount = formatMoney(p.amount, 'IQD', { withCode: true });
        return (
          <Pressable
            key={p.payeeId}
            accessibilityRole="button"
            accessibilityLabel={`${p.name}, ${amount}`}
            accessibilityHint="Shows its transactions"
            onPress={() => router.push(searchHref({ payee: p.payeeId, from, to }))}
            style={styles.row}
          >
            <View style={styles.main}>
              <Text style={styles.name} numberOfLines={1}>
                {p.name}
              </Text>
              <BarRow fraction={p.amount / max} color={theme.color.barNeutral} />
            </View>
            <Text style={styles.amount}>{formatMoney(p.amount, 'IQD')}</Text>
            <Text style={styles.chevron}>›</Text>
          </Pressable>
        );
      })}
      {report.noPayee > 0 ? (
        <Text style={styles.note}>{`Without a payee: ${formatMoney(report.noPayee, 'IQD', { withCode: true })}`}</Text>
      ) : null}
      {report.payees.length > 0 ? <Text style={styles.note}>Tap a payee to see its transactions</Text> : null}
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
  empty: { fontFamily: theme.font.regular, fontSize: 15, color: theme.color.muted },
  row: { minHeight: 44, flexDirection: 'row', alignItems: 'center', gap: theme.space(3) },
  main: { flex: 1, gap: theme.space(1) },
  name: { fontFamily: theme.font.semibold, fontSize: 15, color: theme.color.ink },
  amount: { fontFamily: theme.font.regular, fontSize: 15, color: theme.color.ink, fontVariant: ['tabular-nums'] },
  chevron: { fontFamily: theme.font.semibold, fontSize: 18, color: theme.color.muted },
  note: { fontFamily: theme.font.regular, fontSize: 13, color: theme.color.muted },
});
