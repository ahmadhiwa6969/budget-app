import { type Href, useRouter } from 'expo-router';
import React, { useState } from 'react';
import { ScrollView, StyleSheet, Text, View } from 'react-native';
import { today } from '../../data/serviceUtils';
import { PERIODS } from '../../domain/reports';
import type { Payee, ScheduledTransaction } from '../../domain/types';
import { Chip, ListRow } from '../../ui/components';
import { useRows } from '../shared/useRows';
import { theme } from '../../ui/theme';
import { AgeOfMoneyCard } from './AgeOfMoneyCard';
import { ForecastCard } from './ForecastCard';
import { IncomeSpendingCard } from './IncomeSpendingCard';
import { NetWorthCard } from './NetWorthCard';
import { PayeeCard } from './PayeeCard';
import { SpendingCard } from './SpendingCard';
import { WheresMyMoneySheet } from './WheresMyMoneySheet';
import { useForecastHorizon } from './useForecastHorizon';
import { useReportInput } from './useReportInput';
import { useReportPeriod } from './useReportPeriod';

export function ReportsScreen() {
  const router = useRouter();
  const input = useReportInput();
  const { period, setPeriod } = useReportPeriod();
  const { horizon, setHorizon } = useForecastHorizon();
  const [sheetOpen, setSheetOpen] = useState(false);
  const schedules = useRows<ScheduledTransaction>('scheduled_transactions') ?? [];
  const payees = useRows<Payee>('payees');
  const todayIso = today();
  const currentMonth = todayIso.slice(0, 7);
  return (
    <ScrollView style={styles.root} contentContainerStyle={styles.content} keyboardShouldPersistTaps="handled">
      <View style={styles.column}>
        <Text accessibilityRole="header" style={styles.heading}>
          Reports
        </Text>
        <View style={styles.chips}>
          {PERIODS.map((p) => (
            <Chip key={p.key} label={p.label} selected={p.key === period} onPress={() => setPeriod(p.key)} />
          ))}
        </View>
        <View style={styles.entry}>
          <ListRow
            title="Monthly review"
            subtitle="How a month went"
            accessibilityLabel="Monthly review"
            right={<Text style={styles.chevron}>›</Text>}
            onPress={() => router.push('/review' as Href)}
          />
        </View>
        {input ? (
          <>
            <SpendingCard input={input} period={period} />
            {payees ? <PayeeCard input={input} payees={payees} period={period} /> : null}
            <IncomeSpendingCard input={input} month={currentMonth} />
            <NetWorthCard input={input} month={currentMonth} onOpen={() => setSheetOpen(true)} />
            <ForecastCard input={input} schedules={schedules} today={todayIso} month={currentMonth} horizon={horizon} onHorizon={setHorizon} />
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
  entry: { borderRadius: theme.radius.md, borderWidth: 1, borderColor: theme.color.line, overflow: 'hidden' },
  chevron: { fontFamily: theme.font.semibold, fontSize: 18, color: theme.color.muted },
});
