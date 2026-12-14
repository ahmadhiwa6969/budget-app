import React, { useState } from 'react';
import { StyleSheet, Switch, Text, TextInput, View } from 'react-native';
import { CURRENCIES, type CurrencyCode } from '../../domain/currency';
import { parseAmount } from '../../domain/money';
import type { Account } from '../../domain/types';
import { AmountText, Button, Chip, Keypad, ListRow, Sheet } from '../../ui/components';
import { switchColors } from '../../ui/switchColors';
import { theme } from '../../ui/theme';
import type { DraftAccount } from './draft';
import { StepFrame, stepStyles } from './StepFrame';

const TYPES: { type: Account['type']; label: string }[] = [
  { type: 'cash', label: 'Cash' },
  { type: 'card', label: 'Card' },
  { type: 'wallet', label: 'Wallet' },
];
const typeLabel = (t: Account['type']) => TYPES.find((x) => x.type === t)?.label ?? t;
const CODES = Object.keys(CURRENCIES) as CurrencyCode[];

type Editing = { key: string | null; name: string; type: Account['type']; currency: CurrencyCode; digits: string };

/** Digits for the keypad from minor units ("1240000", "12.50"). */
function toDigits(minor: number, currency: CurrencyCode): string {
  if (minor === 0) return '';
  const { decimals } = CURRENCIES[currency];
  const s = String(minor).padStart(decimals + 1, '0');
  return decimals === 0 ? s : `${s.slice(0, -decimals)}.${s.slice(-decimals)}`;
}

export function AccountsStep({
  accounts,
  onChange,
  onBack,
  onNext,
}: {
  accounts: DraftAccount[];
  onChange: (accounts: DraftAccount[]) => void;
  onBack: () => void;
  onNext: () => void;
}) {
  const [editing, setEditing] = useState<Editing | null>(null);

  const edit = (a: DraftAccount) =>
    setEditing({ key: a.key, name: a.name, type: a.type, currency: a.currency, digits: toDigits(a.startingBalance, a.currency) });
  const add = () => setEditing({ key: null, name: '', type: 'cash', currency: 'IQD', digits: '' });

  const save = () => {
    if (!editing) return;
    const startingBalance = parseAmount(editing.digits || '0', editing.currency) ?? 0;
    const name = editing.name.trim();
    if (editing.key === null) {
      onChange([
        ...accounts,
        { key: `custom-${Date.now()}-${accounts.length}`, name, type: editing.type, currency: editing.currency, startingBalance, enabled: true },
      ]);
    } else {
      onChange(accounts.map((a) => (a.key === editing.key ? { ...a, name, startingBalance } : a)));
    }
    setEditing(null);
  };

  const isNew = editing?.key === null;
  return (
    <StepFrame
      step={3}
      title="Your accounts"
      subtitle="Switch off any you don't have. Tap one to rename it or set what's in it today."
      onBack={onBack}
      onNext={onNext}
      nextDisabled={!accounts.some((a) => a.enabled)}
    >
      <View style={stepStyles.card}>
        {accounts.map((a) => (
          <ListRow
            key={a.key}
            title={a.name}
            subtitle={`${typeLabel(a.type)} · ${a.currency}`}
            onPress={() => edit(a)}
            right={
              <>
                <AmountText minor={a.startingBalance} currency={a.currency} size={14} />
                <Switch
                  accessibilityLabel={`Use ${a.name}`}
                  value={a.enabled}
                  onValueChange={(enabled) => onChange(accounts.map((x) => (x.key === a.key ? { ...x, enabled } : x)))}
                  {...switchColors({ trackOn: true, trackOff: true })}
                />
              </>
            }
          />
        ))}
      </View>
      <View style={styles.add}>
        <Button variant="chip" label="Add account" onPress={add} />
      </View>

      <Sheet visible={editing !== null} onClose={() => setEditing(null)}>
        {editing ? (
          <View style={styles.sheet}>
            <TextInput
              accessibilityLabel="Account name"
              style={stepStyles.input}
              value={editing.name}
              onChangeText={(name) => setEditing({ ...editing, name })}
              placeholder="Account name"
              placeholderTextColor={theme.color.muted}
            />
            {isNew ? (
              <>
                <View style={styles.chips}>
                  {TYPES.map((t) => (
                    <Chip key={t.type} label={t.label} selected={editing.type === t.type} onPress={() => setEditing({ ...editing, type: t.type })} />
                  ))}
                </View>
                <View style={styles.chips}>
                  {CODES.map((c) => (
                    <Chip key={c} label={c} selected={editing.currency === c} onPress={() => setEditing({ ...editing, currency: c, digits: '' })} />
                  ))}
                </View>
              </>
            ) : null}
            <Text style={stepStyles.caption}>Balance today</Text>
            <AmountText minor={parseAmount(editing.digits || '0', editing.currency) ?? 0} currency={editing.currency} size={26} />
            <Keypad value={editing.digits} currency={editing.currency} onChange={(digits) => setEditing({ ...editing, digits })} />
            <Button label="Save account" onPress={save} disabled={editing.name.trim() === ''} />
          </View>
        ) : null}
      </Sheet>
    </StepFrame>
  );
}

const styles = StyleSheet.create({
  add: { marginTop: theme.space(3), alignItems: 'flex-start' },
  sheet: { gap: theme.space(3) },
  chips: { flexDirection: 'row', flexWrap: 'wrap', gap: theme.space(2) },
});
