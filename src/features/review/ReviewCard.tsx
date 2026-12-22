import { type Href, useRouter } from 'expo-router';
import React from 'react';
import { Pressable, StyleSheet, Text, View } from 'react-native';
import { monthLabel } from '../../domain/forecast';
import { Button } from '../../ui/components';
import { theme } from '../../ui/theme';
import { useReviewCard } from './useReviewCard';

/** Plan's offer to review last month: days 1–7, until that review is opened or dismissed. */
export function ReviewCard() {
  const router = useRouter();
  const { month, dismiss } = useReviewCard();
  if (month === null) return null;
  const name = monthLabel(month);

  return (
    <View testID="review-card" style={styles.card}>
      <View style={styles.top}>
        <View style={styles.text}>
          <Text style={styles.title}>{`Your ${name}`}</Text>
          <Text style={styles.body}>{`See how ${name} went.`}</Text>
        </View>
        <Pressable accessibilityRole="button" accessibilityLabel={`Dismiss the ${name} review`} style={styles.close} onPress={dismiss}>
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
