import { type Href, useRouter } from 'expo-router';
import React, { useMemo } from 'react';
import { Pressable, StyleSheet, Text, View } from 'react-native';
import { today } from '../../data/serviceUtils';
import { monthLabel } from '../../domain/forecast';
import { firstBudgetMonth, reviewCandidateMonth, reviewCardMonth } from '../../domain/reports';
import { Button } from '../../ui/components';
import { theme } from '../../ui/theme';
import { useReportInput } from '../reports/useReportInput';
import { useHandledReview, useMarkReviewHandled } from './useReviewCard';

/** Plan's offer to review last month: days 1–7, until that review is opened or dismissed. */
export function ReviewCard() {
  const handled = useHandledReview();
  // The budget's rows are read only while the card could show.
  if (handled === undefined || reviewCandidateMonth(today(), handled) === null) return null;
  return <ReviewOffer handled={handled} />;
}

/** The card itself, once the budget is known to have data to review. */
function ReviewOffer({ handled }: { handled: string | null }) {
  const router = useRouter();
  const markHandled = useMarkReviewHandled();
  const input = useReportInput();
  const firstMonth = useMemo(() => (input ? firstBudgetMonth(input) : null), [input]);
  const month = reviewCardMonth(today(), handled, firstMonth);
  if (month === null) return null;
  const name = monthLabel(month);

  return (
    <View testID="review-card" style={styles.card}>
      <View style={styles.top}>
        <View style={styles.text}>
          <Text style={styles.title}>{`Your ${name}`}</Text>
          <Text style={styles.body}>{`See how ${name} went.`}</Text>
        </View>
        <Pressable accessibilityRole="button" accessibilityLabel={`Dismiss the ${name} review`} style={styles.close} onPress={() => markHandled(month)}>
          <Text style={styles.closeText}>✕</Text>
        </Pressable>
      </View>
      <View style={styles.actions}>
        <Button
          variant="chip"
          label="Open"
          accessibilityLabel={`Open your ${name} review`}
          onPress={() => router.push({ pathname: '/review', params: { month } } as Href)}
        />
      </View>
    </View>
  );
}

const styles = StyleSheet.create({
  card: {
    marginHorizontal: theme.space(4),
    marginBottom: theme.space(3),
    padding: theme.space(3.5),
    borderRadius: theme.radius.md,
    backgroundColor: theme.color.surface,
    gap: theme.space(2),
  },
  top: { flexDirection: 'row', gap: theme.space(2) },
  text: { flex: 1 },
  title: { fontFamily: theme.font.semibold, fontSize: 15, color: theme.color.ink },
  body: { fontFamily: theme.font.regular, fontSize: 13, color: theme.color.muted, marginTop: 2 },
  close: { width: 44, height: 44, alignItems: 'center', justifyContent: 'center', margin: -10 },
  closeText: { fontSize: 14, color: theme.color.muted },
  actions: { flexDirection: 'row' },
});
