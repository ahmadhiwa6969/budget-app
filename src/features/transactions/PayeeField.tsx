import React from 'react';
import { ScrollView, StyleSheet, Text, TextInput, View } from 'react-native';
import type { Payee, Transaction } from '../../domain/types';
import { Chip, useReveal } from '../../ui/components';
import { theme } from '../../ui/theme';
import { matchPayees } from './useQuickAddDefaults';

/**
 * Free-text payee with autocomplete: recent payees while empty, matches while typing. Any text is
 * allowed; the services find or create the payee by name.
 */
export function PayeeField({
  value,
  onChange,
  payees,
  transactions,
}: {
  value: string;
  onChange: (name: string) => void;
  payees: Payee[];
  transactions: Transaction[];
}) {
  const { block, field } = useReveal();
  const matches = matchPayees(payees, transactions, value);
  return (
    <View ref={block} style={styles.wrap}>
      <View style={styles.row}>
        <Text style={styles.label}>Payee</Text>
        <TextInput
          accessibilityLabel="Payee"
          value={value}
          onChangeText={onChange}
          placeholder="Optional"
          placeholderTextColor={theme.color.muted}
          autoCorrect={false}
          {...field}
          style={styles.input}
        />
      </View>
      {matches.length > 0 ? (
        <ScrollView
          testID="payee-suggestions"
          horizontal
          keyboardShouldPersistTaps="handled"
          showsHorizontalScrollIndicator={false}
          contentContainerStyle={styles.suggestions}
        >
          {matches.map((p) => (
            <Chip key={p.id} label={p.name} onPress={() => onChange(p.name)} />
          ))}
        </ScrollView>
      ) : null}
    </View>
  );
}

const styles = StyleSheet.create({
  wrap: { borderBottomWidth: 1, borderBottomColor: theme.color.line },
  row: { minHeight: 44, flexDirection: 'row', alignItems: 'center', gap: theme.space(3), paddingHorizontal: theme.space(3.5) },
  label: { fontFamily: theme.font.regular, fontSize: 14, color: theme.color.muted },
  input: {
    flex: 1,
    // A field on the web is otherwise never narrower than some 20 letters, which large text pushes off the screen.
    minWidth: 0,
    minHeight: 44,
    textAlign: 'right',
    fontFamily: theme.font.semibold,
    fontSize: 14,
    color: theme.color.ink,
  },
  suggestions: { gap: theme.space(1.5), paddingHorizontal: theme.space(3.5), paddingBottom: theme.space(2.5) },
});
