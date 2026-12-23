import React, { useState } from 'react';
import { ScrollView, StyleSheet, Text, TextInput, View } from 'react-native';
import type { CreateAccountInput } from '../../data/services';
import { CURRENCIES, type CurrencyCode } from '../../domain/currency';
import { keypadToMinor } from '../../domain/keypad';
import { formatMoney } from '../../domain/money';
import type { Account } from '../../domain/types';
import { Button, Chip, Keypad, Sheet } from '../../ui/components';
import { theme } from '../../ui/theme';
import { useAction } from '../shared/useAction';

const TYPES: { type: Account['type']; label: string }[] = [
  { type: 'cash', label: 'Cash' },
  { type: 'card', label: 'Card' },
  { type: 'wallet', label: 'Wallet' },
  { type: 'liability', label: 'I owe' },
];
const CURRENCY_CODES = Object.keys(CURRENCIES) as CurrencyCode[];

/** Name, type, currency and starting balance ("Amount you owe" for I owe) → createAccount. */
export function AddAccountSheet({
  onCreate,
  onClose,
}: {
  onCreate: (input: CreateAccountInput) => Promise<unknown>;
  onClose: () => void;
}) {
  const [name, setName] = useState('');
  const [type, setType] = useState<Account['type']>('cash');
  const [currency, setCurrency] = useState<CurrencyCode>('IQD');
  const [digits, setDigits] = useState('');
  const { run, busy, error } = useAction();
  const amount = keypadToMinor(digits, currency);

  return (
    <Sheet visible onClose={onClose}>
      <ScrollView testID="add-account-sheet" keyboardShouldPersistTaps="handled">
        <Text style={styles.title}>Add account</Text>
        <TextInput
          accessibilityLabel="Account name"
          value={name}
          onChangeText={setName}
          placeholder="Name, e.g. Qi Card"
          placeholderTextColor={theme.color.muted}
          style={styles.input}
        />
        <View style={styles.chips}>
          {TYPES.map((t) => (
            <Chip key={t.type} label={t.label} selected={type === t.type} onPress={() => setType(t.type)} />
          ))}
        </View>
        <ScrollView horizontal showsHorizontalScrollIndicator={false} contentContainerStyle={styles.chips} keyboardShouldPersistTaps="handled">
          {CURRENCY_CODES.map((c) => (
            <Chip
              key={c}
              label={c}
              selected={currency === c}
              onPress={() => {
                setCurrency(c);
                setDigits(''); // decimals differ between currencies
              }}
            />
          ))}
        </ScrollView>
        <Text style={styles.label}>{type === 'liability' ? 'Amount you owe' : 'Starting balance'}</Text>
        <Text style={styles.entry}>{formatMoney(amount, currency, { withCode: true })}</Text>
        <Keypad value={digits} currency={currency} onChange={setDigits} />
        {error ? <Text style={styles.error}>{error}</Text> : null}
        <View style={styles.actions}>
          <Button
            label="Create"
            disabled={busy || name.trim() === ''}
            onPress={() =>
              run(async () => {
                await onCreate({ name, type, currency, startingBalance: amount });
                onClose();
              })
            }
          />
        </View>
      </ScrollView>
    </Sheet>
  );
}

const styles = StyleSheet.create({
  title: { fontFamily: theme.font.semibold, fontSize: 18, color: theme.color.ink, marginBottom: theme.space(3) },
  input: {
    minHeight: 44,
    paddingHorizontal: theme.space(3.5),
    borderRadius: 12,
    backgroundColor: theme.color.chip,
    fontFamily: theme.font.regular,
    fontSize: 15,
    color: theme.color.ink,
  },
  chips: { flexDirection: 'row', gap: theme.space(2), marginTop: theme.space(3) },
  label: { fontFamily: theme.font.medium, fontSize: 13, color: theme.color.muted, marginTop: theme.space(4) },
  entry: {
    fontFamily: theme.font.bold,
    fontSize: 28,
    color: theme.color.ink,
    marginVertical: theme.space(2),
    fontVariant: ['tabular-nums'],
  },
  error: { fontFamily: theme.font.regular, fontSize: 13, color: theme.color.overFg, marginTop: theme.space(2) },
  actions: { marginTop: theme.space(3) },
});
