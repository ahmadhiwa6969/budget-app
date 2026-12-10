import React from 'react';
import { Pressable, StyleSheet, Text, View } from 'react-native';
import { formatMoney } from '../../domain/money';
import { Sheet } from '../../ui/components';
import { theme } from '../../ui/theme';
import type { AutoAssignStrategy } from '../../domain/autoAssign';
import { useAction } from '../shared/useAction';

export const AUTO_CHOICES: { strategy: AutoAssignStrategy; label: string }[] = [
  { strategy: 'underfunded', label: 'Underfunded' },
  { strategy: 'assigned_last_month', label: 'Assigned last month' },
  { strategy: 'spent_last_month', label: 'Spent last month' },
];

/** `plans` holds what each strategy would add per category; a choice with a zero total is disabled. */
export function AutoAssignSheet({
  plans,
  onApply,
  onClose,
}: {
  plans: Record<AutoAssignStrategy, Record<string, number>>;
  onApply: (adds: Record<string, number>) => Promise<void>;
  onClose: () => void;
}) {
  const { run, busy, error } = useAction();
  return (
    <Sheet visible onClose={onClose}>
      <View testID="auto-sheet">
        <Text style={styles.title}>Assign Ready to Assign</Text>
        {AUTO_CHOICES.map(({ strategy, label }) => {
          const total = Object.values(plans[strategy]).reduce((s, v) => s + v, 0);
          const amount = formatMoney(total, 'IQD');
          return (
            <Pressable
              key={strategy}
              accessibilityRole="button"
              accessibilityLabel={`${label}, ${amount}`}
              accessibilityState={{ disabled: total === 0 || busy }}
              disabled={total === 0 || busy}
              onPress={() => run(async () => { await onApply(plans[strategy]); onClose(); })}
              style={[styles.choice, total === 0 && styles.disabled]}
            >
              <Text style={styles.label}>{label}</Text>
              <Text style={styles.amount}>{amount}</Text>
            </Pressable>
          );
        })}
        {error ? <Text style={styles.error}>{error}</Text> : null}
      </View>
    </Sheet>
  );
}

const styles = StyleSheet.create({
  title: { fontFamily: theme.font.semibold, fontSize: 18, color: theme.color.ink, marginBottom: theme.space(2) },
  choice: {
    minHeight: 56,
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    paddingHorizontal: theme.space(3.5),
    borderRadius: theme.radius.md,
    backgroundColor: theme.color.chip,
    marginTop: theme.space(2),
  },
  disabled: { opacity: 0.5 },
  label: { fontFamily: theme.font.medium, fontSize: 15, color: theme.color.ink },
  amount: { fontFamily: theme.font.semibold, fontSize: 15, color: theme.color.ink, fontVariant: ['tabular-nums'] },
  error: { fontFamily: theme.font.regular, fontSize: 13, color: theme.color.overFg, marginTop: theme.space(2) },
});
