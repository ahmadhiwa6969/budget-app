import React, { useState } from 'react';
import { StyleSheet, Text, View } from 'react-native';
import { today } from '../../data/serviceUtils';
import { keypadToMinor } from '../../domain/keypad';
import { formatMoney } from '../../domain/money';
import type { Target } from '../../domain/types';
import { Button, Chip, Keypad, MonthSwitcher } from '../../ui/components';
import { theme } from '../../ui/theme';
import { useAction } from '../shared/useAction';

const TYPES: { type: Target['type']; label: string }[] = [
  { type: 'monthly', label: 'Monthly' },
  { type: 'weekly', label: 'Weekly' },
  { type: 'by_date', label: 'By date' },
  { type: 'refill', label: 'Refill up to' },
  { type: 'spending_limit', label: 'Spending limit' },
];
const WEEKDAYS = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'] as const;

type Weekday = Extract<Target, { type: 'weekly' }>['weekday'];

export function TargetEditor({
  target,
  onSave,
  onRemove,
}: {
  target: Target | null;
  onSave: (target: Target) => Promise<void>;
  onRemove: () => Promise<void>;
}) {
  const [type, setType] = useState<Target['type']>(target?.type ?? 'monthly');
  const [digits, setDigits] = useState(target ? String(target.amount) : '');
  const [weekday, setWeekday] = useState<Weekday>(target?.type === 'weekly' ? target.weekday : 1);
  const [month, setMonth] = useState(target?.type === 'by_date' ? target.date : today().slice(0, 7));
  const [invalid, setInvalid] = useState(false);
  const { run, busy, error } = useAction();
  const amount = keypadToMinor(digits, 'IQD');

  const save = () => {
    setInvalid(amount <= 0);
    if (amount <= 0) return;
    const next: Target =
      type === 'weekly'
        ? { type, amount, weekday }
        : type === 'by_date'
          ? { type, amount, date: month }
          : { type, amount };
    void run(() => onSave(next));
  };

  return (
    <View>
      <View style={styles.chips}>
        {TYPES.map((t) => (
          <Chip key={t.type} label={t.label} selected={type === t.type} onPress={() => setType(t.type)} />
        ))}
      </View>
      <Text style={styles.amount}>{formatMoney(amount, 'IQD', { withCode: true })}</Text>
      {type === 'weekly' ? (
        <View style={styles.chips}>
          {WEEKDAYS.map((d, i) => (
            <Chip key={d} label={d} selected={weekday === i} onPress={() => setWeekday(i as Weekday)} />
          ))}
        </View>
      ) : null}
      {type === 'by_date' ? <MonthSwitcher month={month} onChange={setMonth} /> : null}
      <View style={styles.pad}>
        <Keypad value={digits} currency="IQD" onChange={setDigits} />
      </View>
      {invalid ? <Text style={styles.error}>Enter an amount above 0</Text> : null}
      {error ? <Text style={styles.error}>{error}</Text> : null}
      <View style={styles.actions}>
        <Button label="Save target" disabled={busy} onPress={save} />
        {target ? <Button variant="chip" label="Remove target" disabled={busy} onPress={() => void run(onRemove)} /> : null}
      </View>
    </View>
  );
}

const styles = StyleSheet.create({
  chips: { flexDirection: 'row', flexWrap: 'wrap', gap: theme.space(2), marginBottom: theme.space(3) },
  amount: {
    fontFamily: theme.font.semibold,
    fontSize: 28,
    color: theme.color.ink,
    fontVariant: ['tabular-nums'],
    marginBottom: theme.space(3),
  },
  pad: { marginBottom: theme.space(3) },
  error: { fontFamily: theme.font.regular, fontSize: 13, color: theme.color.overFg, marginBottom: theme.space(2) },
  actions: { gap: theme.space(2) },
});
