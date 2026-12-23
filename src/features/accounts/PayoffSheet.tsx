import React, { useMemo, useState } from 'react';
import { Pressable, ScrollView, StyleSheet, Text, TextInput, useWindowDimensions, View } from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { type DebtLine, debtLines, lastPaymentCategory, monthLabel } from '../../domain/forecast';
import { digitsOf, keypadToMinor } from '../../domain/keypad';
import { formatMoney } from '../../domain/money';
import { boostedPayment, type Payoff, payoff, parseInterest } from '../../domain/payoff';
import { addMonths, type ReportInput } from '../../domain/reports';
import type { Target } from '../../domain/types';
import { Button, Keypad, Sheet } from '../../ui/components';
import { theme } from '../../ui/theme';
import { useServices } from '../data';
import { useReportInput } from '../reports/useReportInput';
import { useAction } from '../shared/useAction';
import { CategoryPicker } from '../transactions/CategoryPicker';
import { iqdValue, moneyLabel } from './balances';

const GROWS = "This payment doesn't cover the interest — the debt would grow.";
const TOO_LONG = 'More than 50 years';
const STILL_GROWS = "still doesn't cover the interest";
const INTEREST_ERROR = 'Enter a rate from 0 to 100.';
const NO_RATE = 'Add a USD rate to make it a plan.';
/** Room the pinned part (keypad, button, sheet chrome) needs below the scrolling part. */
const PINNED_HEIGHT = 400;

/** A category target in words, e.g. "IQD 400,000 every month". */
export function targetWords(t: Target): string {
  const amount = formatMoney(t.amount, 'IQD', { withCode: true });
  switch (t.type) {
    case 'monthly':
      return `${amount} every month`;
    case 'weekly':
      return `${amount} every week`;
    case 'by_date':
      return `${amount} by ${monthLabel(t.date)}`;
    case 'refill':
      return `Refill up to ${amount}`;
    case 'spending_limit':
      return `Limit of ${amount}`;
  }
}

const monthsText = (n: number) => (n === 1 ? '1 month' : `${n} months`);

/**
 * Loan payoff planner for an "I owe" account: type a monthly payment (and an optional yearly interest
 * rate) and see when the debt is paid off. A payment that doesn't cover the interest can't be made a plan. Its only write is "Make it a plan": a monthly target equal to
 * the payment (in IQD) on the category used for this debt's payments, or one chosen in the picker.
 * Renders nothing until the report input has loaded.
 */
export function PayoffSheet({
  accountId,
  currentMonth,
  onDone,
  onClose,
}: {
  accountId: string;
  currentMonth: string;
  onDone: (notice: string) => void;
  onClose: () => void;
}) {
  const input = useReportInput();
  const line = useMemo(
    () => (input ? debtLines(input, currentMonth).find((d) => d.accountId === accountId) : undefined),
    [input, currentMonth, accountId],
  );
  if (!input) return null;
  const account = input.accounts.find((a) => a.id === accountId);
  if (!account) return null;
  if (!line)
    return (
      <Sheet visible onClose={onClose}>
        <View testID="payoff-sheet">
          <Text accessibilityRole="header" style={styles.title}>{`Pay off ${account.name}`}</Text>
          <Text style={styles.muted}>{`Nothing owed on ${account.name}.`}</Text>
        </View>
      </Sheet>
    );
  return <Planner input={input} line={line} currentMonth={currentMonth} onDone={onDone} onClose={onClose} />;
}

function Planner({
  input,
  line,
  currentMonth,
  onDone,
  onClose,
}: {
  input: ReportInput;
  line: DebtLine;
  currentMonth: string;
  onDone: (notice: string) => void;
  onClose: () => void;
}) {
  const services = useServices();
  const { currency, name, owed } = line;
  const [digits, setDigits] = useState(() => digitsOf(line.payment, currency));
  const [interestText, setInterestText] = useState('');
  const [categoryId, setCategoryId] = useState(() => lastPaymentCategory(input, line.accountId));
  /** 'row': the category row opened the picker; 'plan': Make it a plan did, so a pick saves. */
  const [picking, setPicking] = useState<'row' | 'plan' | null>(null);
  const { run, busy, error } = useAction();
  const { height } = useWindowDimensions();
  const insets = useSafeAreaInsets();

  const payment = keypadToMinor(digits, currency);
  const aprTenths = parseInterest(interestText);
  const showResults = payment > 0 && aprTenths !== null;
  const result = showResults ? payoff(owed, payment, aprTenths) : null;
  const boosted = boostedPayment(payment);
  const faster = showResults ? payoff(owed, boosted, aprTenths) : null;
  const owedIqd = currency === 'IQD' ? null : iqdValue(owed, currency, input.rates);
  const paymentIqd = iqdValue(payment, currency, input.rates);
  const category = input.categories.find((c) => c.id === categoryId && !c.deleted);
  /** The category's own target when the plan would change it. */
  const replaced = (c: { target: Target | null } | undefined) =>
    c?.target && !(c.target.type === 'monthly' && c.target.amount === paymentIqd) ? c.target : null;
  const replacing = replaced(category);

  const save = (id: string) =>
    run(async () => {
      if (paymentIqd === null) return;
      const old = replaced(input.categories.find((c) => c.id === id));
      await services.updateCategory(id, { target: { type: 'monthly', amount: paymentIqd } });
      onDone(
        `Plan saved: ${formatMoney(paymentIqd, 'IQD', { withCode: true })} every month for ${name}` +
          (old ? ` (replaced ${targetWords(old)})` : ''),
      );
    });
  const makePlan = () => (category ? save(category.id) : setPicking('plan'));

  const outcome = (p: Payoff) =>
    p.kind === 'paid'
      ? `${monthsText(p.months)} — ${monthLabel(addMonths(currentMonth, p.months))}`
      : p.kind === 'grows'
        ? GROWS
        : TOO_LONG;

  return (
    <>
      <Sheet visible={picking === null} onClose={onClose}>
        <View testID="payoff-sheet">
          <ScrollView
            testID="payoff-scroll"
            style={{ maxHeight: Math.max(height - insets.top - insets.bottom - PINNED_HEIGHT, 160) }}
            keyboardShouldPersistTaps="handled"
            nestedScrollEnabled
          >
            <Text accessibilityRole="header" style={styles.title}>{`Pay off ${name}`}</Text>
            <Text testID="payoff-owed" style={styles.muted}>{`You owe ${moneyLabel(owed, currency)}`}</Text>
            {owedIqd !== null ? (
              <Text testID="payoff-owed-iqd" style={styles.hint}>
                {moneyLabel(owedIqd, 'IQD')}
              </Text>
            ) : null}
            <Text style={styles.label}>Monthly payment</Text>
            <Text testID="payoff-entry" style={styles.entry}>
              {moneyLabel(payment, currency)}
            </Text>
            <Text style={styles.label}>Interest (optional)</Text>
            <View style={styles.interestRow}>
              <TextInput
                accessibilityLabel="Interest, % a year"
                value={interestText}
                onChangeText={setInterestText}
                keyboardType="decimal-pad"
                placeholder="0"
                placeholderTextColor={theme.color.muted}
                style={styles.interest}
              />
              <Text style={styles.unit}>% a year</Text>
            </View>
            <Text style={styles.hint}>Most personal debts have none.</Text>
            {aprTenths === null ? (
              <Text testID="payoff-interest-error" style={styles.error}>
                {INTEREST_ERROR}
              </Text>
            ) : null}
            {result && faster ? (
              <View testID="payoff-results" accessibilityLiveRegion="polite" style={styles.results}>
                <Text testID="payoff-result" style={styles.result}>
                  {result.kind === 'paid' ? `Paid off in ${outcome(result)}` : outcome(result)}
                </Text>
                {result.kind === 'paid' ? (
                  <>
                    <Text testID="payoff-total" style={styles.muted}>
                      {`Total paid: ${moneyLabel(result.totalPaid, currency)}`}
                    </Text>
                    {aprTenths ? (
                      <Text testID="payoff-interest" style={styles.muted}>
                        {`Interest: ${moneyLabel(result.interest, currency)}`}
                      </Text>
                    ) : null}
                  </>
                ) : null}
                <Text testID="payoff-faster" style={styles.muted}>
                  {`+25% (${moneyLabel(boosted, currency)}): ${faster.kind === 'grows' ? STILL_GROWS : outcome(faster)}`}
                </Text>
              </View>
            ) : null}
            <Pressable
              accessibilityRole="button"
              accessibilityLabel={`Pay from category, ${category ? category.name : 'Choose'}`}
              style={styles.row}
              onPress={() => setPicking('row')}
            >
              <Text style={styles.rowLabel}>Pay from category</Text>
              <Text style={styles.rowValue}>{category ? category.name : 'Choose'}</Text>
            </Pressable>
            {replacing ? (
              <Text testID="payoff-replaces" style={styles.replaces}>
                {`Replaces its target: ${targetWords(replacing)}`}
              </Text>
            ) : null}
          </ScrollView>
          <View testID="keypad">
            <Keypad value={digits} currency={currency} onChange={setDigits} />
          </View>
          {error ? <Text style={styles.error}>{error}</Text> : null}
          {paymentIqd === null && payment > 0 ? <Text style={styles.error}>{NO_RATE}</Text> : null}
          <View style={styles.actions}>
            <Button
              label="Make it a plan"
              disabled={!showResults || result?.kind === 'grows' || busy || paymentIqd === null}
              onPress={makePlan}
            />
          </View>
        </View>
      </Sheet>
      {picking ? (
        <CategoryPicker
          categories={input.categories}
          groups={input.groups}
          transactions={input.transactions}
          selectedId={category?.id ?? null}
          onPick={(id) => {
            setCategoryId(id);
            setPicking(null);
            if (picking === 'plan') save(id);
          }}
          onClose={() => setPicking(null)}
        />
      ) : null}
    </>
  );
}

const styles = StyleSheet.create({
  title: { fontFamily: theme.font.semibold, fontSize: 18, color: theme.color.ink },
  muted: { fontFamily: theme.font.regular, fontSize: 14, color: theme.color.muted, marginTop: theme.space(1), fontVariant: ['tabular-nums'] },
  hint: { fontFamily: theme.font.regular, fontSize: 12, color: theme.color.muted, fontVariant: ['tabular-nums'] },
  label: { fontFamily: theme.font.medium, fontSize: 15, color: theme.color.ink, marginTop: theme.space(2) },
  entry: { fontFamily: theme.font.bold, fontSize: 28, color: theme.color.ink, marginTop: theme.space(1), fontVariant: ['tabular-nums'] },
  interestRow: { flexDirection: 'row', alignItems: 'center', gap: theme.space(2), marginTop: theme.space(1) },
  interest: {
    minHeight: 44,
    width: 88,
    paddingHorizontal: theme.space(3),
    borderRadius: 12,
    borderWidth: 1,
    borderColor: theme.color.line,
    backgroundColor: theme.color.bg,
    fontFamily: theme.font.regular,
    fontSize: 15,
    color: theme.color.ink,
  },
  replaces: { fontFamily: theme.font.medium, fontSize: 13, color: theme.color.underFg, marginTop: -theme.space(1) },
  unit: { fontFamily: theme.font.medium, fontSize: 15, color: theme.color.ink },
  results: { marginTop: theme.space(2) },
  result: { fontFamily: theme.font.semibold, fontSize: 15, color: theme.color.ink },
  row: {
    minHeight: 44,
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    marginVertical: theme.space(2),
  },
  rowLabel: { fontFamily: theme.font.medium, fontSize: 15, color: theme.color.ink },
  rowValue: { fontFamily: theme.font.semibold, fontSize: 15, color: theme.color.accent },
  actions: { marginTop: theme.space(4) },
  error: { fontFamily: theme.font.regular, fontSize: 13, color: theme.color.overFg, marginTop: theme.space(2) },
});
