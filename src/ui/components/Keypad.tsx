import React from 'react';
import { Pressable, StyleSheet, Text, View } from 'react-native';
import { CURRENCIES, CurrencyCode } from '../../domain/currency';
import { applyKey, KeypadKey } from '../../domain/keypad';
import { theme } from '../theme';

export function Keypad({
  value,
  currency,
  onChange,
  compact,
}: {
  value: string;
  currency: CurrencyCode;
  onChange: (digits: string) => void;
  /** Lower keys, for a sheet on a small screen. */
  compact?: boolean;
}) {
  const bottomLeft: KeypadKey = CURRENCIES[currency].decimals === 0 ? '000' : '.';
  const rows: KeypadKey[][] = [
    ['1', '2', '3'],
    ['4', '5', '6'],
    ['7', '8', '9'],
    [bottomLeft, '0', 'back'],
  ];
  return (
    <View style={[styles.grid, compact && styles.compactGrid]}>
      {rows.map((row, i) => (
        <View key={i} style={styles.row}>
          {row.map((k) => (
            <Pressable
              key={k}
              accessibilityRole="button"
              accessibilityLabel={k === 'back' ? 'Delete digit' : undefined}
              style={[styles.key, compact && styles.compactKey]}
              onPress={() => onChange(applyKey(value, k, currency))}
            >
              <Text style={styles.keyText}>{k === 'back' ? '⌫' : k}</Text>
            </Pressable>
          ))}
        </View>
      ))}
    </View>
  );
}

const styles = StyleSheet.create({
  grid: { gap: theme.space(2) },
  compactGrid: { gap: theme.space(1.5) },
  row: { flexDirection: 'row', gap: theme.space(2) },
  key: {
    flex: 1,
    height: 56,
    borderRadius: 12,
    backgroundColor: theme.color.chip,
    alignItems: 'center',
    justifyContent: 'center',
  },
  compactKey: { height: 46 },
  keyText: {
    fontFamily: theme.font.medium,
    fontSize: 22,
    color: theme.color.ink,
    fontVariant: ['tabular-nums'],
  },
});
