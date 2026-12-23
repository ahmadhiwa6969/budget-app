import Feather from '@expo/vector-icons/Feather';
import { type Href, useRouter } from 'expo-router';
import React, { useMemo } from 'react';
import { Pressable, StyleSheet, Text, View } from 'react-native';
import { possibleDuplicates } from '../../domain/capture/decide';
import type { Transaction } from '../../domain/types';
import { theme } from '../../ui/theme';
import { countsLabel, isOpen, readyToApprove } from './captured';
import { useCaptureItems, useCheckOnFocus } from './useCapture';
import { useOneTap } from './useTapGuard';

/** Plan's way to what came from the payment apps. Hidden when nothing waits there. */
export function CapturedCard({ transactions }: { transactions: Transaction[] | null }) {
  const router = useRouter();
  const tap = useOneTap();
  useCheckOnFocus();
  const items = useCaptureItems();
  const counts = useMemo(
    () =>
      transactions &&
      countsLabel({
        approve: readyToApprove(transactions).length,
        check: items.filter(isOpen).length,
        // Without captured messages there is nothing to compare.
        duplicates: items.length > 0 ? possibleDuplicates(items, transactions, Date.now()).length : 0,
      }),
    [transactions, items],
  );
  if (!counts) return null;
  return (
    <Pressable
      testID="captured-card"
      accessibilityRole="button"
      accessibilityLabel={`From your payment apps, ${counts}`}
      onPress={() => tap(() => router.push('/captured' as Href))}
      style={styles.card}
    >
      <View style={styles.text}>
        <Text style={styles.title}>From your payment apps</Text>
        <Text style={styles.body}>{counts}</Text>
      </View>
      <Feather name="chevron-right" size={20} color={theme.color.muted} />
    </Pressable>
  );
}

const styles = StyleSheet.create({
  card: {
    minHeight: 48,
    flexDirection: 'row',
    alignItems: 'center',
    gap: theme.space(2),
    marginHorizontal: theme.space(4),
    marginBottom: theme.space(3),
    padding: theme.space(3.5),
    borderRadius: theme.radius.md,
    backgroundColor: theme.color.surface,
  },
  text: { flex: 1 },
  title: { fontFamily: theme.font.semibold, fontSize: 15, color: theme.color.ink },
  body: { fontFamily: theme.font.regular, fontSize: 13, color: theme.color.ink2, marginTop: 2 },
});
