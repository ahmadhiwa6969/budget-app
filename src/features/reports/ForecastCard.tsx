import React, { useMemo } from 'react';
import { StyleSheet, Text, View } from 'react-native';
import { forecast, HORIZONS, monthLabel, type Horizon } from '../../domain/forecast';
import { formatMoney } from '../../domain/money';
import type { ReportInput } from '../../domain/reports';
import type { ScheduledTransaction } from '../../domain/types';
import { Chip } from '../../ui/components';
import { theme } from '../../ui/theme';

const BAR_MAX = 64;
const SHORT_MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];

/** `month` must be the current month (the one `today` is in): the pace comes from the months before it. */
export function ForecastCard({
  input,
  schedules,
  today,
  month,
  horizon,
  onHorizon,
}: {
  input: ReportInput;
  schedules: ScheduledTransaction[];
  today: string;
  month: string;
  horizon: Horizon;
  onHorizon: (h: Horizon) => void;
}) {
  const f = useMemo(() => forecast(input, month, horizon, { schedules, today }), [input, schedules, today, month, horizon]);

  return (
    <View testID="forecast-card" style={styles.card}>
      <Text style={styles.title}>Forecast</Text>
      <View style={styles.chips}>
        {HORIZONS.map((h) => (
          <Chip
            key={h}
            label={`${h} months`}
            accessibilityLabel={`Forecast ${h} months`}
            selected={h === horizon}
            onPress={() => onHorizon(h)}
          />
        ))}
      </View>
      {f.kind === 'needsHistory' ? (
        <Text style={styles.note}>Forecast needs one full month of history.</Text>
      ) : (
        <ForecastBody f={f} horizon={horizon} />
      )}
      {f.kind === 'ready' ? (
        <Text style={styles.note}>A simple projection from your recent months. It doesn't know about one-off costs yet.</Text>
      ) : null}
    </View>
  );
}

function ForecastBody({ f, horizon }: { f: Extract<ReturnType<typeof forecast>, { kind: 'ready' }>; horizon: Horizon }) {
  const { points } = f;
  const last = points[points.length - 1];
  const max = Math.max(0, ...points.map((p) => Math.abs(p.wallets)));
  const pace = f.basis === 'targets' ? 'based on your targets' : `based on your last ${f.monthsUsed === 1 ? 'month' : `${f.monthsUsed} months`}`;
  const basis = f.scheduled ? `${pace} + your scheduled items` : pace;

  return (
    <>
      <Text testID="forecast-end" style={styles.figure}>
        {`In ${horizon} months: ${formatMoney(last.wallets, 'IQD', { withCode: true })}`}
      </Text>
      <View style={styles.chart}>
        {points.map((p, i) => (
          <View
            key={p.month}
            accessible
            accessibilityLabel={`${monthLabel(p.month)}: ${formatMoney(p.wallets, 'IQD', { withCode: true })}`}
            style={styles.col}
          >
            <View style={styles.barArea}>
              <View
                testID={`fc-bar-${p.month}`}
                style={[
                  styles.bar,
                  {
                    height: max === 0 ? 0 : Math.round((Math.abs(p.wallets) / max) * BAR_MAX),
                    backgroundColor: p.wallets >= 0 ? theme.color.accent : theme.color.overFg,
                  },
                ]}
              />
            </View>
            {/* 12 bars are too narrow for every name: label every other month. */}
            <Text style={styles.barLabel} numberOfLines={1}>
              {points.length > 6 && i % 2 === 1 ? '' : SHORT_MONTHS[Number(p.month.slice(5, 7)) - 1]}
            </Text>
          </View>
        ))}
      </View>
      <Row label="Income" value={formatMoney(f.income, 'IQD')} />
      <Row label="Spending" value={formatMoney(f.spending, 'IQD')} />
      <Text testID="forecast-basis" style={styles.note}>
        {basis}
      </Text>
      <Text testID="forecast-pace" style={styles.pace}>
        {`${formatMoney(f.net, 'IQD', { signDisplay: 'always' })} a month`}
      </Text>
      <Row testID="forecast-net-worth" label={`Net worth in ${horizon} months`} value={formatMoney(last.netWorth, 'IQD')} />
      {f.runOutMonth ? (
        <Text testID="forecast-runout" style={styles.runOut}>
          {`At this pace your wallets run out in ${monthLabel(f.runOutMonth)}.`}
        </Text>
      ) : null}
      {f.debts ? (
        <Text testID="forecast-debts" style={styles.note}>
          {f.debts.kind === 'paidOffBy' ? `Debts paid off by ${monthLabel(f.debts.month)}` : "Some debts have no payments yet."}
        </Text>
      ) : null}
    </>
  );
}

function Row({ label, value, testID }: { label: string; value: string; testID?: string }) {
  return (
    <View style={styles.row}>
      <Text style={styles.rowLabel}>{label}</Text>
      <Text testID={testID} style={styles.rowValue}>{value}</Text>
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
  chips: { flexDirection: 'row', flexWrap: 'wrap', gap: theme.space(2) },
  figure: { fontFamily: theme.font.bold, fontSize: 24, color: theme.color.ink },
  chart: { flexDirection: 'row', gap: 4 },
  col: { flex: 1, gap: theme.space(1) },
  barArea: { height: BAR_MAX, justifyContent: 'flex-end' },
  bar: { borderRadius: 3 },
  barLabel: { fontFamily: theme.font.regular, fontSize: 11, color: theme.color.muted, textAlign: 'center', minHeight: 14 },
  row: { flexDirection: 'row', justifyContent: 'space-between', minHeight: 28, alignItems: 'center' },
  rowLabel: { fontFamily: theme.font.regular, fontSize: 15, color: theme.color.ink2 },
  rowValue: { fontFamily: theme.font.semibold, fontSize: 15, color: theme.color.ink },
  pace: { fontFamily: theme.font.semibold, fontSize: 15, color: theme.color.ink },
  runOut: { fontFamily: theme.font.semibold, fontSize: 14, color: theme.color.overFg },
  note: { fontFamily: theme.font.regular, fontSize: 13, color: theme.color.muted },
});
