import { type Href, useRouter } from 'expo-router';
import React, { useSyncExternalStore } from 'react';
import { StyleSheet, Text, useWindowDimensions, View } from 'react-native';
import type { PaymentDraft } from '../../domain/draft';
import { keypadToMinor } from '../../domain/keypad';
import { formatMoney } from '../../domain/money';
import { Button } from '../../ui/components';
import { theme } from '../../ui/theme';
import { useOneTap } from '../capture/useTapGuard';
import { useDraftStore } from '../data';
import { fitDigits } from './format';

/** From here on, Continue in the line goes below the text: beside it there is no room on a small phone. */
const LARGE_TEXT = 1.5;

const never = () => () => {};
/** The unfinished payment that can be offered; null when there is none, or its form is open. */
function useOffered(): PaymentDraft | null {
  const store = useDraftStore();
  return useSyncExternalStore(store?.onChange ?? never, store?.offered ?? (() => null), () => null);
}

function titleOf(d: PaymentDraft): string {
  const amount = keypadToMinor(fitDigits(d.digits, d.currency), d.currency);
  return amount > 0 ? `Unfinished payment · ${formatMoney(amount, d.currency)}` : 'Unfinished payment';
}

/** On Plan, when Android closed the app during a payment. It never opens the form or saves anything by itself. */
export function UnfinishedCard() {
  const router = useRouter();
  const tap = useOneTap();
  const store = useDraftStore();
  const draft = useOffered();
  if (!store || !draft) return null;
  return (
    <View testID="draft-card" style={styles.card}>
      <Text style={styles.title}>{titleOf(draft)}</Text>
      <View style={styles.actions}>
        <Button
          variant="chip"
          label="Continue"
          accessibilityLabel="Continue the unfinished payment"
          onPress={() => tap(() => router.push({ pathname: '/add', params: { draft: '1' } } as Href))}
        />
        <Button variant="ghost" label="Discard" accessibilityLabel="Discard the unfinished payment" onPress={() => void store.remove(draft.id)} />
      </View>
    </View>
  );
}

/**
 * The same in an empty Add form. Android opens an app that it closed on the link it was started with, so after the widget's + the owner
 * comes back to an empty form instead of Plan; the first key there would replace the draft.
 */
export function UnfinishedRow({ onResume }: { onResume: (draft: PaymentDraft) => void }) {
  const draft = useOffered();
  const isLarge = useWindowDimensions().fontScale >= LARGE_TEXT;
  if (!draft) return null;
  return (
    <View testID="draft-row" style={[styles.row, isLarge && styles.column]}>
      <Text style={[styles.title, !isLarge && styles.grow]}>{titleOf(draft)}</Text>
      <Button variant="chip" label="Continue" accessibilityLabel="Continue the unfinished payment" onPress={() => onResume(draft)} />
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
  title: { fontFamily: theme.font.semibold, fontSize: 15, color: theme.color.ink, fontVariant: ['tabular-nums'] },
  // They go below each other when large text leaves no room.
  actions: { flexDirection: 'row', flexWrap: 'wrap', gap: theme.space(2) },
  row: { flexDirection: 'row', alignItems: 'center', gap: theme.space(2), paddingHorizontal: theme.space(4), paddingBottom: theme.space(2) },
  column: { flexDirection: 'column', alignItems: 'flex-start' },
  grow: { flex: 1 },
});
