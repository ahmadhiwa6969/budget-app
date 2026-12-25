import React, { useEffect, useMemo, useState } from 'react';
import { Pressable, StyleSheet, Text, View } from 'react-native';
import { today } from '../../data/serviceUtils';
import { formatMoney } from '../../domain/money';
import { periodRange, spendingReport, type Period, type ReportInput } from '../../domain/reports';
import { CategoryBadge } from '../../ui/components';
import { theme } from '../../ui/theme';
import { BarRow } from './BarRow';

export function SpendingCard({ input, period }: { input: ReportInput; period: Period }) {
  const report = useMemo(() => {
    const { from, to } = periodRange(period, today().slice(0, 7));
    return spendingReport(input, from, to);
  }, [input, period]);
  const [groupId, setGroupId] = useState<string | null>(null);
  useEffect(() => setGroupId(null), [period]);

  const group = report.groups.find((g) => g.groupId === groupId) ?? null;
  const maxGroup = Math.max(0, ...report.groups.map((g) => g.amount));

  return (
    <View style={styles.card}>
      <Text style={styles.title}>Spending</Text>
      <Text testID="spending-total" style={styles.total}>
        {formatMoney(report.total, 'IQD', { withCode: true })}
      </Text>
      {report.groups.length === 0 ? (
        <Text style={styles.empty}>No spending in this period.</Text>
      ) : group ? (
        <>
          <Pressable
            accessibilityRole="button"
            accessibilityLabel="All groups"
            onPress={() => setGroupId(null)}
            style={styles.back}
          >
            <Text style={styles.backText}>‹ All groups</Text>
          </Pressable>
          {group.categories.map((c) => (
            <View
              key={c.categoryId}
              accessible
              accessibilityLabel={`${c.name}, ${formatMoney(c.amount, 'IQD')}`}
              style={styles.row}
            >
              <CategoryBadge icon={c.icon} color={c.color} size={32} name={c.name} groupName={c.groupName} />
              <View style={styles.main}>
                <Text style={styles.name}>{c.name}</Text>
                <BarRow fraction={c.amount / group.categories[0].amount} color={c.color} />
              </View>
              <Text style={styles.amount}>{formatMoney(c.amount, 'IQD')}</Text>
            </View>
          ))}
        </>
      ) : (
        report.groups.map((g) => {
          const pct = Math.round((g.amount * 100) / report.total);
          return (
            <Pressable
              key={g.groupId}
              accessibilityRole="button"
              accessibilityLabel={`${g.name}, ${formatMoney(g.amount, 'IQD')}, ${pct}%`}
              accessibilityHint="Shows its categories"
              onPress={() => setGroupId(g.groupId)}
              style={styles.row}
            >
              <View style={styles.main}>
                <Text style={styles.name}>{g.name}</Text>
                <BarRow fraction={g.amount / maxGroup} color={g.color} testID={`spending-bar-${g.groupId}`} />
              </View>
              <Text style={styles.amount}>{formatMoney(g.amount, 'IQD')}</Text>
              <Text style={styles.pct}>{pct}%</Text>
              <Text style={styles.chevron}>›</Text>
            </Pressable>
          );
        })
      )}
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
  total: { fontFamily: theme.font.bold, fontSize: 24, color: theme.color.ink },
  empty: { fontFamily: theme.font.regular, fontSize: 15, color: theme.color.muted },
  back: { minHeight: 44, justifyContent: 'center' },
  backText: { fontFamily: theme.font.semibold, fontSize: 15, color: theme.color.accent },
  row: { minHeight: 44, flexDirection: 'row', alignItems: 'center', gap: theme.space(3) },
  main: { flex: 1, gap: theme.space(1) },
  name: { fontFamily: theme.font.semibold, fontSize: 15, color: theme.color.ink },
  amount: { fontFamily: theme.font.regular, fontSize: 15, color: theme.color.ink },
  chevron: { fontFamily: theme.font.semibold, fontSize: 18, color: theme.color.muted },
  pct: { fontFamily: theme.font.regular, fontSize: 13, color: theme.color.muted, minWidth: 40, textAlign: 'right' },
});
