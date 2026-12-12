import React, { useState } from 'react';
import { ScrollView, StyleSheet, Text, View } from 'react-native';
import { today } from '../../data/serviceUtils';
import { PERIODS } from '../../domain/reports';
import { Chip } from '../../ui/components';
import { theme } from '../../ui/theme';
import { AgeOfMoneyCard } from './AgeOfMoneyCard';
import { IncomeSpendingCard } from './IncomeSpendingCard';
import { NetWorthCard } from './NetWorthCard';
import { SpendingCard } from './SpendingCard';
import { WheresMyMoneySheet } from './WheresMyMoneySheet';
import { useReportInput } from './useReportInput';
import { useReportPeriod } from './useReportPeriod';

export function ReportsScreen() {
  const input = useReportInput();
  const { period, setPeriod } = useReportPeriod();
  const [sheetOpen, setSheetOpen] = useState(false);
  const todayIso = today();
  const currentMonth = todayIso.slice(0, 7);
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
        {input ? (
          <>
            <SpendingCard input={input} period={period} />
            <IncomeSpendingCard input={input} month={currentMonth} />
            <NetWorthCard input={input} month={currentMonth} onOpen={() => setSheetOpen(true)} />
            <AgeOfMoneyCard input={input} today={todayIso} />
          </>
        ) : null}
        {sheetOpen ? <WheresMyMoneySheet month={currentMonth} onClose={() => setSheetOpen(false)} /> : null}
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
