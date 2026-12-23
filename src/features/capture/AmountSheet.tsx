import React, { useState } from 'react';
import { StyleSheet, Text, View } from 'react-native';
import type { CaptureCurrency } from '../../domain/capture/types';
import { keypadToMinor } from '../../domain/keypad';
import { formatMoney } from '../../domain/money';
import { Button, Chip, Keypad, Sheet } from '../../ui/components';
import { theme } from '../../ui/theme';
import { fitDigits, minorToDigits } from '../transactions/format';
import { formStyles } from '../transactions/parts';

/** Types an amount that the message does not offer. `currencies` are those that the message can be in. */
export function AmountSheet({
  minor,
  currency: initial,
  currencies,
  onDone,
  onClose,
}: {
  minor: number;
  currency: CaptureCurrency;
  currencies: CaptureCurrency[];
  onDone: (minor: number, currency: CaptureCurrency) => void;
  onClose: () => void;
}) {
  const [currency, setCurrency] = useState(initial);
  const [digits, setDigits] = useState(() => minorToDigits(minor, initial));
  const typed = keypadToMinor(digits, currency);
  return (
    <Sheet visible onClose={onClose}>
      <View testID="amount-sheet" style={styles.sheet}>
        <Text style={styles.title}>Amount</Text>
        <Text style={styles.amount}>{formatMoney(typed, currency, { withCode: true })}</Text>
        {currencies.length > 1 ? (
          <View style={formStyles.chipRow}>
            {currencies.map((c) => (
              <Chip
                key={c}
                label={c}
                selected={c === currency}
                onPress={() => {
                  setCurrency(c);
                  setDigits(fitDigits(digits, c));
                }}
              />
            ))}
          </View>
        ) : null}
        <Keypad value={digits} currency={currency} onChange={setDigits} />
        <Button label="Done" disabled={typed <= 0} onPress={() => onDone(typed, currency)} />
      </View>
    </Sheet>
  );
}

const styles = StyleSheet.create({
  sheet: { gap: theme.space(3) },
  title: { fontFamily: theme.font.semibold, fontSize: 18, color: theme.color.ink },
  amount: { fontFamily: theme.font.bold, fontSize: 32, color: theme.color.ink, fontVariant: ['tabular-nums'], textAlign: 'center' },
});
