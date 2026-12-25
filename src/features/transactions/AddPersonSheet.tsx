import React, { useState } from 'react';
import { ScrollView, StyleSheet, Text, TextInput, View } from 'react-native';
import { createPersonTries } from '../../data/entryTries';
import { CURRENCIES, type CurrencyCode } from '../../domain/currency';
import type { Account, Category } from '../../domain/types';
import { Button, Chip, Sheet } from '../../ui/components';
import { theme } from '../../ui/theme';
import { useRepo, useServices } from '../data';
import { useAction } from '../shared/useAction';
import { addPerson, findPerson, type LoanKind, owesMe } from './loan';
import type { QuickAddData } from './useQuickAddDefaults';

const CURRENCY_CODES = Object.keys(CURRENCIES) as CurrencyCode[];

/** Adds someone for the chosen loan kind (see addPerson) and picks them; a known name is picked, not added again. */
export function AddPersonSheet({
  kind,
  data,
  currency: initialCurrency,
  onAdded,
  onClose,
}: {
  kind: LoanKind;
  data: QuickAddData;
  /** The new "I owe" account's currency to start on (the chosen account's). */
  currency: CurrencyCode;
  onAdded: (id: string) => void;
  onClose: () => void;
}) {
  const repo = useRepo();
  const services = useServices();
  const { run, busy, error } = useAction();
  const [attempt] = useState(() => createPersonTries(repo));
  const [name, setName] = useState('');
  const [currency, setCurrency] = useState(initialCurrency);
  const existing = findPerson(kind, name, data);
  const iOwe = !owesMe(kind);
  // Save also brings back a hidden category or closed account: say so before it happens.
  const away = existing ? (iOwe ? (existing as Account).closed : (existing as Category).hidden) : false;
  const back = iOwe ? 'Their account is closed. Save reopens it and picks them.' : 'They are hidden. Save shows them again and picks them.';
  const hint = existing
    ? `Already added${iOwe ? ` (${(existing as Account).currency})` : ''}. ${away ? back : 'Save picks them.'}`
    : iOwe
      ? kind === 'paidBack'
        ? 'Adds an "I owe" account starting at 0. Set what you owed in Accounts.'
        : 'Adds an "I owe" account for this person.'
      : 'Adds a "Lent to" category for this person.';
  return (
    <Sheet visible onClose={onClose}>
      <View testID="add-person-sheet" style={styles.body}>
        <Text accessibilityRole="header" style={styles.title}>
          Add person
        </Text>
        <TextInput
          accessibilityLabel="Name"
          value={name}
          onChangeText={setName}
          placeholder="Their name"
          placeholderTextColor={theme.color.muted}
          autoFocus
          style={styles.input}
        />
        {iOwe && !existing ? (
          <ScrollView horizontal showsHorizontalScrollIndicator={false} contentContainerStyle={styles.chips} keyboardShouldPersistTaps="handled">
            {CURRENCY_CODES.map((c) => (
              <Chip key={c} label={c} selected={c === currency} onPress={() => setCurrency(c)} />
            ))}
          </ScrollView>
        ) : null}
        <Text style={styles.hint}>{hint}</Text>
        {error ? <Text style={styles.error}>{error}</Text> : null}
        <Button
          label="Save"
          disabled={busy || name.trim() === ''}
          onPress={() => run(async () => onAdded(await attempt((id) => addPerson(repo, services, kind, name, currency, id))))}
        />
      </View>
    </Sheet>
  );
}

const styles = StyleSheet.create({
  body: { gap: theme.space(3) },
  title: { fontFamily: theme.font.semibold, fontSize: 18, color: theme.color.ink },
  input: {
    minHeight: 48,
    borderRadius: 12,
    paddingHorizontal: theme.space(3.5),
    backgroundColor: theme.color.chip,
    fontFamily: theme.font.regular,
    fontSize: 16,
    color: theme.color.ink,
  },
  chips: { gap: theme.space(1.5) },
  hint: { fontFamily: theme.font.regular, fontSize: 13, color: theme.color.muted },
  error: { fontFamily: theme.font.regular, fontSize: 13, color: theme.color.overFg },
});
