import React from 'react';
import { StyleSheet, Text, View } from 'react-native';
import type { CurrencyCode } from '../../domain/currency';
import { LineInput } from '../../ui/components';
import { theme } from '../../ui/theme';
import { formatRate, rateToText } from './format';
import { FormRow } from './parts';

/**
 * Rate for a foreign-currency transaction: "1 USD = 1,500 IQD" (or "Set rate" when there is none).
 * Tapping switches to a rate input; `text` null means "use `rateMilli`".
 */
export function RateRow({
  currency,
  rateMilli,
  text,
  onText,
}: {
  currency: CurrencyCode;
  rateMilli: number | null;
  text: string | null;
  onText: (t: string) => void;
}) {
  if (text === null)
    return (
      <FormRow
        label="Rate"
        value={rateMilli === null ? 'Set rate' : `1 ${currency} = ${formatRate(rateMilli)} IQD`}
        onPress={() => onText(rateMilli === null ? '' : rateToText(rateMilli))}
      />
    );
  return (
    <View style={styles.row}>
      <Text style={styles.label}>{`Rate (IQD per 1 ${currency})`}</Text>
      <LineInput
        accessibilityLabel="Rate"
        value={text}
        onChangeText={onText}
        keyboardType="decimal-pad"
        autoFocus
        placeholder="e.g. 1,500"
        placeholderTextColor={theme.color.muted}
        style={styles.input}
      />
    </View>
  );
}

const styles = StyleSheet.create({
  row: {
    minHeight: 44,
    flexDirection: 'row',
    alignItems: 'center',
    gap: theme.space(3),
    paddingHorizontal: theme.space(3.5),
    borderBottomWidth: 1,
    borderBottomColor: theme.color.line,
  },
  label: { fontFamily: theme.font.regular, fontSize: 14, color: theme.color.muted },
  input: { flex: 1, minHeight: 44, textAlign: 'right', fontFamily: theme.font.semibold, fontSize: 14, color: theme.color.ink, fontVariant: ['tabular-nums'] },
});
