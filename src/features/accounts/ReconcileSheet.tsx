import React, { useState } from 'react';
import { StyleSheet, Text, View } from 'react-native';
import { keypadToMinor } from '../../domain/keypad';
import type { Account, Transaction } from '../../domain/types';
import { Button, Keypad, Sheet } from '../../ui/components';
import { theme } from '../../ui/theme';
import { useAction } from '../shared/useAction';
import { isLiability, moneyLabel } from './balances';

/**
 * "Is your balance X?" (X = cleared balance). Yes reconciles at X; No asks for the actual balance and
 * reconciles at that, which adds an adjustment. An "I owe" account is asked and answered as the
 * positive amount owed; the sign is converted here.
 */
export function ReconcileSheet({
  account,
  clearedBalance,
  onReconcile,
  onDone,
  onClose,
}: {
  account: Account;
  clearedBalance: number;
  onReconcile: (actualBalance: number) => Promise<Transaction | null>;
  onDone: (notice: string) => void;
  onClose: () => void;
}) {
  const owed = isLiability(account);
  const sign = owed ? -1 : 1;
  const [entering, setEntering] = useState(false);
  const [digits, setDigits] = useState('');
  const { run, busy, error } = useAction();
  const shown = moneyLabel(sign * clearedBalance, account.currency);
  const entered = keypadToMinor(digits, account.currency);

  const reconcileAt = (actual: number) =>
    run(async () => {
      const adjustment = await onReconcile(actual);
      onDone(
        adjustment
          ? `Adjustment of ${moneyLabel(sign * adjustment.amount, account.currency)} added`
          : 'Reconciled',
      );
    });

  return (
    <Sheet visible onClose={onClose}>
      <View testID="reconcile-sheet">
        {!entering ? (
          <>
            <Text style={styles.title}>{owed ? `Do you owe ${shown}?` : `Is your balance ${shown}?`}</Text>
            <Text style={styles.body}>Compare with your card, wallet app or the cash you hold.</Text>
            <View style={styles.actions}>
              <Button label="Yes" disabled={busy} onPress={() => reconcileAt(clearedBalance)} />
              <Button variant="chip" label="No" disabled={busy} onPress={() => setEntering(true)} />
            </View>
          </>
        ) : (
          <>
            <Text style={styles.title}>{owed ? 'Enter the amount you owe' : 'Enter your actual balance'}</Text>
            <Text style={styles.entry}>{moneyLabel(entered, account.currency)}</Text>
            <Keypad value={digits} currency={account.currency} onChange={setDigits} />
            <View style={styles.actions}>
              <Button label="Save" disabled={busy} onPress={() => reconcileAt(sign * entered)} />
            </View>
          </>
        )}
        {error ? <Text style={styles.error}>{error}</Text> : null}
      </View>
    </Sheet>
  );
}

const styles = StyleSheet.create({
  title: { fontFamily: theme.font.semibold, fontSize: 18, color: theme.color.ink },
  body: { fontFamily: theme.font.regular, fontSize: 14, color: theme.color.muted, marginTop: theme.space(1) },
  entry: {
    fontFamily: theme.font.bold,
    fontSize: 28,
    color: theme.color.ink,
    marginVertical: theme.space(3),
    fontVariant: ['tabular-nums'],
  },
  actions: { gap: theme.space(2), marginTop: theme.space(4) },
  error: { fontFamily: theme.font.regular, fontSize: 13, color: theme.color.overFg, marginTop: theme.space(2) },
});
