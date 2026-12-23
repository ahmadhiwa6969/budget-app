import React from 'react';
import { ScrollView, StyleSheet, Text, View } from 'react-native';
import type { Account } from '../../domain/types';
import { Chip, ListRow, Sheet } from '../../ui/components';
import { theme } from '../../ui/theme';

/** Sheet listing accounts to choose from (expense / income). */
export function AccountPicker({
  title = 'Account',
  accounts,
  onPick,
  onClose,
}: {
  title?: string;
  accounts: Account[];
  onPick: (id: string) => void;
  onClose: () => void;
}) {
  return (
    <Sheet visible onClose={onClose}>
      <View testID="account-picker">
        <Text style={styles.title}>{title}</Text>
        <ScrollView style={styles.list} keyboardShouldPersistTaps="handled" nestedScrollEnabled>
          {accounts.map((a) => (
            <ListRow key={a.id} title={a.name} subtitle={a.currency} onPress={() => onPick(a.id)} />
          ))}
        </ScrollView>
      </View>
    </Sheet>
  );
}

/** A labelled row of account chips (transfer From / To). */
export function AccountChips({
  label,
  accounts,
  selectedId,
  onPick,
  testID,
}: {
  label: string;
  accounts: Account[];
  selectedId: string | null;
  onPick: (id: string) => void;
  testID: string;
}) {
  return (
    <View style={styles.chips}>
      <Text style={styles.label}>{label}</Text>
      <ScrollView testID={testID} horizontal showsHorizontalScrollIndicator={false} contentContainerStyle={styles.chipRow} keyboardShouldPersistTaps="handled">
        {accounts.map((a) => (
          <Chip key={a.id} label={a.name} selected={a.id === selectedId} onPress={() => onPick(a.id)} />
        ))}
      </ScrollView>
    </View>
  );
}

const styles = StyleSheet.create({
  title: { fontFamily: theme.font.semibold, fontSize: 18, color: theme.color.ink, marginBottom: theme.space(2) },
  list: { maxHeight: 420 },
  chips: { gap: theme.space(1.5) },
  label: { fontFamily: theme.font.regular, fontSize: 13, color: theme.color.muted },
  chipRow: { gap: theme.space(1.5) },
});
