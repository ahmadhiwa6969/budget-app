import React, { useState } from 'react';
import { StyleSheet, Text, View } from 'react-native';
import { keypadToMinor } from '../../domain/keypad';
import { formatMoney } from '../../domain/money';
import { Button, Keypad, Sheet } from '../../ui/components';
import { theme } from '../../ui/theme';
import { useAction } from '../shared/useAction';

export type AssignTarget = { id: string; name: string; assigned: number; available: number; needed: number | null };

export function AssignSheet({
  category,
  onAssign,
  onMove,
  onCover,
  onClose,
}: {
  category: AssignTarget;
  onAssign: (amount: number) => Promise<void>;
  onMove: () => void;
  onCover: () => void;
  onClose: () => void;
}) {
  const [digits, setDigits] = useState(category.assigned !== 0 ? String(category.assigned) : '');
  const { run, busy, error } = useAction();
  const amount = keypadToMinor(digits, 'IQD');
  const overspent = category.available < 0;
  return (
    <Sheet visible onClose={onClose}>
      <View testID="assign-sheet">
        <Text style={styles.title}>{category.name}</Text>
        <Text style={styles.entry}>{formatMoney(amount, 'IQD', { withCode: true })}</Text>
        {category.needed !== null ? <Line label="Needed this month" value={category.needed} /> : null}
        <Line label="Available" value={category.available} />
        <View style={styles.pad}>
          <Keypad value={digits} currency="IQD" onChange={setDigits} />
        </View>
        {error ? <Text style={styles.error}>{error}</Text> : null}
        <View style={styles.actions}>
          <Button label="Assign" disabled={busy} onPress={() => run(async () => { await onAssign(amount); onClose(); })} />
          {overspent ? (
            <Button variant="chip" label="Cover overspending" onPress={onCover} />
          ) : (
            <Button variant="chip" label="Move money" onPress={onMove} />
          )}
        </View>
      </View>
    </Sheet>
  );
}

function Line({ label, value }: { label: string; value: number }) {
  return (
    <View style={styles.line}>
      <Text style={styles.lineLabel}>{label}</Text>
      <Text style={[styles.lineValue, value < 0 && { color: theme.color.overFg }]}>{formatMoney(value, 'IQD')}</Text>
    </View>
  );
}

const styles = StyleSheet.create({
  title: { fontFamily: theme.font.semibold, fontSize: 18, color: theme.color.ink },
  entry: {
    fontFamily: theme.font.bold,
    fontSize: 28,
    color: theme.color.ink,
    marginVertical: theme.space(2),
    fontVariant: ['tabular-nums'],
  },
  line: { flexDirection: 'row', justifyContent: 'space-between', paddingVertical: theme.space(1) },
  lineLabel: { fontFamily: theme.font.regular, fontSize: 14, color: theme.color.muted },
  lineValue: { fontFamily: theme.font.semibold, fontSize: 14, color: theme.color.ink, fontVariant: ['tabular-nums'] },
  pad: { marginTop: theme.space(3) },
  error: { fontFamily: theme.font.regular, fontSize: 13, color: theme.color.overFg, marginTop: theme.space(2) },
  actions: { gap: theme.space(2), marginTop: theme.space(3) },
});
