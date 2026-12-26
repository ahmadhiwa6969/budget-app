import { type Href, useRouter } from 'expo-router';
import React, { useEffect, useMemo, useState } from 'react';
import { Pressable, ScrollView, StyleSheet, Text, View } from 'react-native';
import { today } from '../../data/serviceUtils';
import { monthLabel } from '../../domain/forecast';
import { formatMoney } from '../../domain/money';
import {
  addMonths,
  type CategoryChange,
  firstBudgetMonth,
  monthReview,
  type MonthReview,
  type ReviewExpense,
} from '../../domain/reports';
import type { Payee } from '../../domain/types';
import { Button, MonthSwitcher } from '../../ui/components';
import { theme } from '../../ui/theme';
import { ScreenHeader } from '../categories/ScreenHeader';
import { showCurrentMonthOnPlan } from '../plan/planMonth';
import { useReportInput } from '../reports/useReportInput';
import { useRows } from '../shared/useRows';
import { dateLabel } from '../transactions/format';
import { useMarkReviewHandled } from './useReviewCard';

/** How many new payees are listed before "and {n} more". */
const MAX_PAYEES = 5;

const iqd = (amount: number) => formatMoney(amount, 'IQD', { withCode: true });
const signedIqd = (amount: number) => formatMoney(amount, 'IQD', { withCode: true, signDisplay: 'always' });

/** "+150%", "−40%", "0%", or "new" for a category with no spending the month before. */
function pctLabel(pct: number | null): string {
  if (pct === null) return 'new';
  const sign = pct > 0 ? '+' : pct < 0 ? '−' : '';
  return `${sign}${Math.abs(pct)}%`;
}

/** "Your {Month}": how a month went. `month` (default: last month) is where the picker starts. */
export function ReviewScreen({ month: initial }: { month?: string }) {
  const router = useRouter();
  const input = useReportInput();
  const payees = useRows<Payee>('payees');
  const markHandled = useMarkReviewHandled();
  const currentMonth = today().slice(0, 7);
  const lastMonth = addMonths(currentMonth, -1);
  const [month, setMonth] = useState(initial ?? lastMonth);

  useEffect(() => {
    if (month === lastMonth) markHandled(month);
  }, [month, lastMonth, markHandled]);

  const review = useMemo(
    () => (input && payees ? monthReview(input, payees, month, currentMonth) : null),
    [input, payees, month, currentMonth],
  );
  const firstMonth = useMemo(() => (input ? firstBudgetMonth(input) : null) ?? currentMonth, [input, currentMonth]);

  // Each arrow stops at its own limit, so a month opened outside the range can still step back into it.
  const pick = (next: string) => {
    if (next > month ? next <= currentMonth : next >= firstMonth) setMonth(next);
  };
  const back = () => {
    if (router.canGoBack()) router.back();
    else router.replace('/(tabs)/plan' as Href);
  };

  return (
    <View style={styles.root}>
      <ScreenHeader title={`Your ${monthLabel(month)}`} onBack={back} />
      <ScrollView contentContainerStyle={styles.content}>
        <View style={styles.column}>
          <MonthSwitcher month={month} onChange={pick} />
          {month === currentMonth ? <Text style={styles.centred}>So far this month.</Text> : null}
          {review?.empty ? <Text style={styles.centred}>{`Nothing was recorded in ${monthLabel(month)}.`}</Text> : null}
          {review && !review.empty ? <Sections review={review} current={month === currentMonth} /> : null}
        </View>
      </ScrollView>
    </View>
  );
}

function Sections({ review, current }: { review: MonthReview; current: boolean }) {
  const router = useRouter();
  const name = monthLabel(review.month);
  const { spent, received } = review.uncategorised;
  const morePayees = review.newPayees.length - MAX_PAYEES;

  return (
    <>
      <View testID="review-summary" style={styles.card}>
        <Row label="Income" value={iqd(review.income)} />
        <Row label="Spending" value={iqd(review.spending)} />
        <Row label="Net" value={signedIqd(review.net)} over={review.net < 0} />
      </View>

      {spent > 0 || received > 0 ? (
        <Card testID="review-uncategorised" title="Needs a category">
          {spent > 0 ? <Row label="Spent" value={iqd(spent)} /> : null}
          {received > 0 ? <Row label="Received" value={iqd(received)} /> : null}
          <Text style={styles.note}>Income, Spending and the categories below leave it out. Ready to Assign counts it.</Text>
          <Button
            variant="chip"
            label="Choose categories"
            onPress={() =>
              router.dismissTo({ pathname: '/(tabs)/accounts', params: { filter: 'needs-category', month: review.month } } as unknown as Href)
            }
          />
        </Card>
      ) : null}

      <Card testID="review-changes" title={`Changes vs ${monthLabel(review.previous)}`}>
        <Changes title="Went up" rows={review.increases} none="No category went up." />
        <Changes title="Went down" rows={review.decreases} none="No category went down." />
      </Card>

      <Card testID="review-overspent" title="Overspent">
        {!review.planned ? (
          <Text style={styles.note}>{`Nothing was assigned in ${name}, so there is no plan to compare against.`}</Text>
        ) : review.overspent.length === 0 ? (
          <Text style={styles.note}>No category was overspent.</Text>
        ) : (
          review.overspent.map((c) => <Row key={c.categoryId} label={c.name} value={`${iqd(c.amount)} over`} over />)
        )}
      </Card>

      {review.biggest.length > 0 ? (
        <Card testID="review-biggest" title="Biggest expenses">
          {review.biggest.map((e) => (
            <ExpenseRow key={e.transactionId} expense={e} />
          ))}
        </Card>
      ) : null}

      <Card testID="review-new-payees" title="New payees">
        {review.newPayees.length === 0 ? <Text style={styles.note}>No new payees.</Text> : null}
        {review.newPayees.slice(0, MAX_PAYEES).map((p) => (
          <Row key={p.payeeId} label={p.name} value={iqd(p.net)} />
        ))}
        {morePayees > 0 ? <Text style={styles.note}>{`and ${morePayees} more`}</Text> : null}
      </Card>

      <Card testID="review-leftover" title="Ready to Assign">
        <Text style={styles.body}>
          {`${current ? `Unassigned so far in ${name}` : `Left unassigned at the end of ${name}`}: ${iqd(review.leftover)}`}
        </Text>
        {review.readyToAssignNow > 0 ? (
          <>
            <Text style={styles.body}>{`Ready to Assign now: ${iqd(review.readyToAssignNow)}`}</Text>
            {/* dismissTo returns to the open tabs; push and navigate would stack a second Plan. */}
            <Button
              label="Assign it"
              onPress={() => {
                showCurrentMonthOnPlan();
                router.dismissTo('/(tabs)/plan' as Href);
              }}
            />
          </>
        ) : (
          <Text style={styles.body}>
            {review.readyToAssignNow < 0
              ? `Ready to Assign is short by ${iqd(-review.readyToAssignNow)}.`
              : 'Everything is assigned now.'}
          </Text>
        )}
      </Card>
    </>
  );
}

function Card({ testID, title, children }: { testID: string; title: string; children: React.ReactNode }) {
  return (
    <View testID={testID} style={styles.card}>
      <Text accessibilityRole="header" style={styles.title}>
        {title}
      </Text>
      {children}
    </View>
  );
}

function Changes({ title, rows, none }: { title: string; rows: CategoryChange[]; none: string }) {
  return (
    <View>
      <Text style={styles.subtitle}>{title}</Text>
      {rows.length === 0 ? <Text style={styles.note}>{none}</Text> : null}
      {rows.map((c) => (
        <Row key={c.categoryId} label={c.name} value={`${signedIqd(c.change)} · ${pctLabel(c.pct)}`} />
      ))}
    </View>
  );
}

function Row({ label, value, over = false }: { label: string; value: string; over?: boolean }) {
  return (
    <View accessible accessibilityLabel={`${label}, ${value}`} style={styles.row}>
      <Text style={styles.label} numberOfLines={1}>
        {label}
      </Text>
      <Text style={[styles.value, over && styles.over]}>{value}</Text>
    </View>
  );
}

function ExpenseRow({ expense: e }: { expense: ReviewExpense }) {
  const router = useRouter();
  const native = e.currency === 'IQD' ? '' : `${formatMoney(e.amount, e.currency, { withCode: true })} · `;
  const amount = `${native}${iqd(e.amountIqd)}`;
  const date = dateLabel(e.date);
  return (
    <Pressable
      accessibilityRole="button"
      accessibilityLabel={`${e.label}, ${amount}, ${date}`}
      onPress={() => router.push({ pathname: '/add', params: { id: e.transactionId } } as Href)}
      style={styles.expense}
    >
      <View style={styles.expenseText}>
        <Text style={styles.label} numberOfLines={1}>
          {e.label}
        </Text>
        <Text style={styles.expenseLine}>{`${amount} · ${date}`}</Text>
      </View>
      <Text style={styles.chevron}>›</Text>
    </Pressable>
  );
}

const styles = StyleSheet.create({
  root: { flex: 1, backgroundColor: theme.color.bg },
  content: { paddingHorizontal: theme.space(4), paddingBottom: theme.space(10), alignItems: 'center' },
  column: { width: '100%', maxWidth: 720, gap: theme.space(3) },
  centred: { fontFamily: theme.font.regular, fontSize: 14, color: theme.color.muted, textAlign: 'center' },
  card: {
    backgroundColor: theme.color.surface,
    borderRadius: theme.radius.md,
    borderWidth: 1,
    borderColor: theme.color.line,
    padding: theme.space(4),
    gap: theme.space(2),
  },
  title: { fontFamily: theme.font.semibold, fontSize: 15, color: theme.color.ink2 },
  subtitle: { fontFamily: theme.font.semibold, fontSize: 13, color: theme.color.muted },
  note: { fontFamily: theme.font.regular, fontSize: 14, color: theme.color.muted },
  body: { fontFamily: theme.font.regular, fontSize: 15, color: theme.color.ink },
  row: { minHeight: 32, flexDirection: 'row', alignItems: 'center', gap: theme.space(3) },
  // Left, so an Arabic name stays with its row on the web too (its text direction is automatic there).
  label: { flex: 1, textAlign: 'left', fontFamily: theme.font.regular, fontSize: 15, color: theme.color.ink },
  value: { fontFamily: theme.font.semibold, fontSize: 14, color: theme.color.ink, fontVariant: ['tabular-nums'] },
  over: { color: theme.color.overFg },
  expense: { minHeight: 48, flexDirection: 'row', alignItems: 'center', gap: theme.space(3) },
  expenseText: { flex: 1 },
  expenseLine: { fontFamily: theme.font.regular, fontSize: 13, color: theme.color.muted, marginTop: 2, fontVariant: ['tabular-nums'] },
  chevron: { fontFamily: theme.font.semibold, fontSize: 18, color: theme.color.muted },
});
