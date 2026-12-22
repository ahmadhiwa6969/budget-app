import { type Href, useRouter } from 'expo-router';
import React, { useMemo } from 'react';
import { StyleSheet, Text, View } from 'react-native';
import { today } from '../../data/serviceUtils';
import { type BillSuggestion, detectBills } from '../../domain/bills';
import { dismissedBillKeys } from '../../domain/budgetSettings';
import { formatMoney } from '../../domain/money';
import { ruleLabel } from '../../domain/schedule';
import type {
  Account,
  BudgetSetting,
  Category,
  Payee,
  RateEntry,
  ScheduledTransaction,
  Transaction,
} from '../../domain/types';
import { Button } from '../../ui/components';
import { theme } from '../../ui/theme';
import { useServices } from '../data';
import { useAction } from '../shared/useAction';
import { useRows } from '../shared/useRows';
import { dateLabel } from '../transactions/format';

/** How many suggestions show at once; dismissing one brings the next forward. */
const MAX_SHOWN = 3;

/** "IQD 35,000 · Every month · next 5 Jan 2027"; a foreign amount adds its IQD estimate when a rate is known. */
export function billLine(s: BillSuggestion, now: string = today()): string {
  const native = formatMoney(s.typicalAmount, s.currency, { withCode: true });
  const amount =
    s.currency === 'IQD' || s.typicalIqd === null
      ? native
      : `${native} (≈ ${formatMoney(s.typicalIqd, 'IQD', { withCode: true })})`;
  return `${amount} · ${ruleLabel(s.rule)} · next ${dateLabel(s.nextDate, now)}`;
}

/** Plan's "Looks like a regular bill": repeating spending with no schedule yet. Hidden when there is none. `transactions` are Plan's (null: loading). */
export function BillSuggestions({ transactions }: { transactions: Transaction[] | null }) {
  const accounts = useRows<Account>('accounts');
  const categories = useRows<Category>('categories');
  const payees = useRows<Payee>('payees');
  const schedules = useRows<ScheduledTransaction>('scheduled_transactions');
  const rates = useRows<RateEntry>('rates');
  const settings = useRows<BudgetSetting>('budget_settings');
  const now = today();
  const bills = useMemo(
    () =>
      accounts && categories && payees && transactions && schedules && rates && settings
        ? detectBills({ accounts, categories, payees, transactions, schedules, rates }, now, dismissedBillKeys(settings))
        : [],
    [accounts, categories, payees, transactions, schedules, rates, settings, now],
  );
  if (bills.length === 0) return null;
  const shown = bills.slice(0, MAX_SHOWN);

  return (
    <View testID="bill-suggestions" style={styles.root}>
      <View style={styles.header}>
        <Text accessibilityRole="header" style={styles.headerText}>
          LOOKS LIKE A REGULAR BILL
        </Text>
      </View>
      <View style={styles.card}>
        {shown.map((s, i) => (
          <SuggestionRow key={s.id} suggestion={s} line={billLine(s, now)} last={i === shown.length - 1} />
        ))}
      </View>
    </View>
  );
}

function SuggestionRow({ suggestion: s, line, last }: { suggestion: BillSuggestion; line: string; last: boolean }) {
  const router = useRouter();
  const services = useServices();
  const { run, busy, error } = useAction();
  const schedule = () =>
    router.push({ pathname: '/add', params: { id: s.latestTransactionId, repeat: s.rule.freq } } as Href);

  return (
    <View testID={`bill-${s.id}`} style={[styles.row, !last && styles.rowLine]}>
      <View accessible accessibilityLabel={`${s.name}, ${line}`}>
        <Text style={styles.title} numberOfLines={1}>
          {s.name}
        </Text>
        <Text style={styles.line}>{line}</Text>
      </View>
      <View style={styles.actions}>
        <Button variant="chip" label="Schedule it" accessibilityLabel={`Schedule ${s.name}`} disabled={busy} onPress={schedule} />
        <Button
          variant="chip"
          label="Not a bill"
          accessibilityLabel={`Not a bill: ${s.name}`}
          disabled={busy}
          onPress={() => run(() => services.dismissBill(s.key))}
        />
      </View>
      {error ? <Text style={styles.error}>{error}</Text> : null}
    </View>
  );
}

const styles = StyleSheet.create({
  root: { marginTop: theme.space(3) },
  header: { minHeight: 44, justifyContent: 'center', paddingHorizontal: theme.space(5) },
  headerText: { fontFamily: theme.font.semibold, fontSize: 12, letterSpacing: 0.72, color: theme.color.muted },
  card: {
    marginHorizontal: theme.space(4),
    borderRadius: theme.radius.md,
    backgroundColor: theme.color.surface,
    overflow: 'hidden',
  },
  row: { paddingHorizontal: theme.space(3.5), paddingVertical: theme.space(2.5) },
  rowLine: { borderBottomWidth: StyleSheet.hairlineWidth, borderBottomColor: theme.color.line },
  // Left, so an Arabic name stays above its line on the web too (its text direction is automatic there).
  title: { fontFamily: theme.font.medium, fontSize: 15, color: theme.color.ink, textAlign: 'left' },
  line: {
    fontFamily: theme.font.regular,
    fontSize: 13,
    color: theme.color.muted,
    marginTop: 2,
    fontVariant: ['tabular-nums'],
  },
  actions: { flexDirection: 'row', flexWrap: 'wrap', gap: theme.space(2), marginTop: theme.space(2) },
  error: { fontFamily: theme.font.regular, fontSize: 13, color: theme.color.overFg, marginTop: theme.space(1) },
});
