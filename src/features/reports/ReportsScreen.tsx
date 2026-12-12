import React from 'react';
import { ScrollView, StyleSheet, Text, View } from 'react-native';
import { PERIODS } from '../../domain/reports';
import { Chip } from '../../ui/components';
import { theme } from '../../ui/theme';
import { SpendingCard } from './SpendingCard';
import { useReportInput } from './useReportInput';
import { useReportPeriod } from './useReportPeriod';

export function ReportsScreen() {
  const input = useReportInput();
  const { period, setPeriod } = useReportPeriod();
  return (
    <ScrollView style={styles.root} contentContainerStyle={styles.content}>
      <View style={styles.column}>
        <Text accessibilityRole="header" style={styles.heading}>
          Reports
        </Text>
        <View style={styles.chips}>
          {PERIODS.map((p) => (
            <Chip key={p.key} label={p.label} selected={p.key === period} onPress={() => setPeriod(p.key)} />
          ))}
        </View>
        {input ? <SpendingCard input={input} period={period} /> : null}
        {/* Task 4: Income vs spending, Net worth, Age of Money */}
      </View>
    </ScrollView>
  );
}

const styles = StyleSheet.create({
  root: { flex: 1, backgroundColor: theme.color.bg },
  content: { padding: theme.space(4), alignItems: 'center' },
  column: { width: '100%', maxWidth: 720, gap: theme.space(3) },
  heading: { fontFamily: theme.font.bold, fontSize: 28, color: theme.color.ink },
  chips: { flexDirection: 'row', flexWrap: 'wrap', gap: theme.space(2) },
});
