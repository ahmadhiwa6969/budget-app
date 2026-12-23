import React, { useMemo, useState } from 'react';
import { ScrollView, StyleSheet, Text, View } from 'react-native';
import type { Account } from '../../domain/types';
import { Chip } from '../../ui/components';
import { theme } from '../../ui/theme';
import { isLiability } from '../accounts/balances';
import { RegisterScreen } from '../accounts/RegisterScreen';
import { PlanScreen } from '../plan/PlanScreen';
import { useRows } from '../shared/useRows';

/**
 * The Plan route in the wide layout: Plan, and beside it the register of an on-budget account
 * (the first one by default) with an account switcher on top.
 */
export function PlanWithRegister() {
  const accounts = useRows<Account>('accounts');
  const onBudget = useMemo(
    () =>
      (accounts ?? [])
        .filter((a) => !isLiability(a) && !a.closed)
        .sort((a, b) => a.sort - b.sort || (a.id < b.id ? -1 : 1)),
    [accounts],
  );
  const [chosen, setChosen] = useState<string | null>(null);
  const selected = onBudget.find((a) => a.id === chosen) ?? onBudget[0] ?? null;

  return (
    <View style={styles.root}>
      <View style={styles.plan}>
        <PlanScreen />
      </View>
      <View testID="register-pane" style={styles.pane}>
        {onBudget.length > 0 ? (
          <ScrollView
            testID="account-switcher"
            horizontal
            showsHorizontalScrollIndicator={false}
            keyboardShouldPersistTaps="handled"
            style={styles.switcherScroll}
            contentContainerStyle={styles.switcher}
          >
            {onBudget.map((a) => (
              <Chip key={a.id} label={a.name} selected={a.id === selected?.id} onPress={() => setChosen(a.id)} />
            ))}
          </ScrollView>
        ) : null}
        {selected ? (
          <RegisterScreen key={selected.id} id={selected.id} embedded />
        ) : accounts ? (
          <Text style={styles.empty}>No accounts yet.</Text>
        ) : null}
      </View>
    </View>
  );
}

const styles = StyleSheet.create({
  root: { flex: 1, flexDirection: 'row', backgroundColor: theme.color.bg },
  plan: { flex: 1, minWidth: 0 },
  pane: { flex: 1, minWidth: 0, maxWidth: 560, borderLeftWidth: 1, borderLeftColor: theme.color.line },
  switcherScroll: { flexGrow: 0 },
  switcher: { gap: theme.space(2), paddingHorizontal: theme.space(4), paddingTop: theme.space(5) },
  empty: {
    fontFamily: theme.font.regular,
    fontSize: 14,
    color: theme.color.muted,
    textAlign: 'center',
    paddingVertical: theme.space(8),
  },
});
