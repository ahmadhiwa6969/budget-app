import React, { useState } from 'react';
import { Pressable, StyleSheet, Text, View } from 'react-native';
import { CURRENCIES } from '../../domain/currency';
import { keypadToMinor } from '../../domain/keypad';
import type { Account, Category, CategoryGroup, Transaction } from '../../domain/types';
import { Button, Keypad, Sheet } from '../../ui/components';
import { theme } from '../../ui/theme';
import { useAction } from '../shared/useAction';
import { CategoryPicker } from '../transactions/CategoryPicker';
import { categoryName } from '../transactions/useQuickAddDefaults';
import { isLiability, moneyLabel } from './balances';

/** Keypad digits for a non-negative minor amount ("1250" IQD, "12.50" USD). */
function digitsOf(minor: number, decimals: number): string {
  if (minor <= 0) return '';
  if (decimals === 0) return String(minor);
  const s = String(minor).padStart(decimals + 1, '0');
  return `${s.slice(0, -decimals)}.${s.slice(-decimals)}`;
}

/**
 * "Set balance": type the balance the account should have; one adjustment row covers the difference.
 * The keypad starts at the current balance. An "I owe" account is entered as the positive amount owed
 * (like Reconcile) and has no category row. The keypad has no minus key, so a negative balance on an
 * on-budget account (or a liability in credit) cannot be entered; the keypad then starts empty and
 * Save stays disabled until a key is pressed, so one tap cannot write an adjustment nobody typed.
 */
export function SetBalanceSheet({
  account,
  balance,
  categories,
  groups,
  transactions,
  onSave,
  onDone,
  onClose,
}: {
  account: Account;
  /** The balance the account screen shows (native minor units, negative = owed for liabilities). */
  balance: number;
  categories: Category[];
  groups: CategoryGroup[];
  /** The budget's transactions, for the picker's most-used row. */
  transactions: Transaction[];
  /** `categoryId` null = Ready to Assign. */
  onSave: (actualMinor: number, categoryId: string | null) => Promise<Transaction | null>;
  onDone: (notice: string) => void;
  onClose: () => void;
}) {
  const owed = isLiability(account);
  const sign = owed ? -1 : 1;
  const [digits, setDigits] = useState(() => digitsOf(sign * balance, CURRENCIES[account.currency].decimals));
  const [startedEmpty] = useState(digits === '');
  const [typed, setTyped] = useState(false);
  const [categoryId, setCategoryId] = useState<string | null>(null);
  const [picking, setPicking] = useState(false);
  const { run, busy, error } = useAction();
  const entered = keypadToMinor(digits, account.currency);
  const diff = entered - sign * balance; // in the screen's terms (owed amount for a liability)
  const category = categories.find((c) => c.id === categoryId);
  const rta = categories.find((c) => c.systemKey === 'rta');

  const save = () =>
    run(async () => {
      const adjustment = await onSave(sign * entered, owed ? null : categoryId);
      onDone(adjustment ? `Balance set to ${moneyLabel(entered, account.currency)}` : 'Balance unchanged');
    });

  return (
    <>
      <Sheet visible={!picking} onClose={onClose}>
        <View testID="set-balance-sheet">
          <Text style={styles.title}>Set balance</Text>
          <Text style={styles.muted}>
            {owed ? 'You owe' : 'Current balance'} {moneyLabel(sign * balance, account.currency)}
          </Text>
          <Text testID="set-balance-entry" style={styles.entry}>
            {moneyLabel(entered, account.currency)}
          </Text>
          <Text testID="set-balance-diff" style={styles.muted}>
            Difference {moneyLabel(diff, account.currency)}
          </Text>
          {!owed && diff !== 0 ? (
            <Pressable accessibilityRole="button" accessibilityLabel="Category" style={styles.row} onPress={() => setPicking(true)}>
              <Text style={styles.rowLabel}>{diff < 0 ? 'Take it from' : 'Put it in'}</Text>
              <Text style={styles.rowValue}>{categoryName(category ?? rta ?? { systemKey: 'rta', name: 'Ready to Assign' } as Category)}</Text>
            </Pressable>
          ) : null}
          <Keypad
            value={digits}
            currency={account.currency}
            onChange={(d) => {
              setDigits(d);
              setTyped(true);
            }}
          />
          {error ? <Text style={styles.error}>{error}</Text> : null}
          <View style={styles.actions}>
            <Button label="Save" disabled={busy || diff === 0 || (startedEmpty && !typed)} onPress={save} />
          </View>
        </View>
      </Sheet>
      {picking ? (
        <CategoryPicker
          categories={categories}
          groups={groups}
          allowReadyToAssign
          transactions={transactions}
          inflow={diff > 0}
          selectedId={categoryId ?? rta?.id ?? null}
          onPick={(id) => {
            setCategoryId(id === rta?.id ? null : id);
            setPicking(false);
          }}
          onClose={() => setPicking(false)}
        />
      ) : null}
    </>
  );
}

const styles = StyleSheet.create({
  title: { fontFamily: theme.font.semibold, fontSize: 18, color: theme.color.ink },
  muted: { fontFamily: theme.font.regular, fontSize: 14, color: theme.color.muted, marginTop: theme.space(1), fontVariant: ['tabular-nums'] },
  entry: { fontFamily: theme.font.bold, fontSize: 28, color: theme.color.ink, marginTop: theme.space(2), fontVariant: ['tabular-nums'] },
  row: {
    minHeight: 44,
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    marginVertical: theme.space(2),
  },
  rowLabel: { fontFamily: theme.font.medium, fontSize: 15, color: theme.color.ink },
  rowValue: { fontFamily: theme.font.semibold, fontSize: 15, color: theme.color.accent },
  actions: { marginTop: theme.space(4) },
  error: { fontFamily: theme.font.regular, fontSize: 13, color: theme.color.overFg, marginTop: theme.space(2) },
});
