import React, { useMemo } from 'react';
import { StyleSheet, Text, View } from 'react-native';
import { ageOfMoney, type ReportInput } from '../../domain/reports';
import { theme } from '../../ui/theme';

export function AgeOfMoneyCard({ input, today }: { input: ReportInput; today: string }) {
  const age = useMemo(() => ageOfMoney(input, today), [input, today]);
  return (
    <View style={styles.card}>
      <Text style={styles.title}>Age of Money</Text>
      <Text style={styles.figure}>{age === null ? 'Not enough history yet' : `${age} days`}</Text>
      <Text style={styles.explainer}>How long money sits before you spend it. Higher is calmer.</Text>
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
  figure: { fontFamily: theme.font.bold, fontSize: 24, color: theme.color.ink },
  explainer: { fontFamily: theme.font.regular, fontSize: 13, color: theme.color.muted },
});
