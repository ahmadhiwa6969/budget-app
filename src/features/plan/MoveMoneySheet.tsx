import React, { useState } from 'react';
import { Pressable, ScrollView, StyleSheet, Text, View } from 'react-native';
import { keypadToMinor } from '../../domain/keypad';
import { formatMoney } from '../../domain/money';
import { Button, Keypad, Sheet } from '../../ui/components';
import { theme } from '../../ui/theme';
import { useAction } from '../shared/useAction';

export type Option = { id: string; name: string; available: number };

/**
 * move: send money from `category` to a chosen destination. cover: bring an overspent
 * `category` back to zero from a chosen source. `options` are the categories to pick from.
 */
export function MoveMoneySheet({
  mode,
  category,
  options,
  onMove,
  onClose,
}: {
  mode: 'move' | 'cover';
  category: Option;
  options: Option[];
  onMove: (fromId: string, toId: string, amount: number) => Promise<void>;
  onClose: () => void;
}) {
  const cover = mode === 'cover';
  const [pickedId, setPickedId] = useState<string | null>(null);
  const [digits, setDigits] = useState(!cover && category.available > 0 ? String(category.available) : '');
  const { run, busy, error } = useAction();
  const picked = options.find((o) => o.id === pickedId) ?? null;
  const amount = keypadToMinor(digits, 'IQD');

  const pick = (o: Option) => {
    setPickedId(o.id);
    if (cover) setDigits(String(Math.max(Math.min(-category.available, o.available), 0)));
  };
  const source = cover ? picked : category;
  const left = source ? source.available - amount : null;

  const confirm = () =>
    run(async () => {
      if (!picked) return;
      if (cover) await onMove(picked.id, category.id, amount);
      else await onMove(category.id, picked.id, amount);
      onClose();
    });

  return (
    <Sheet visible onClose={onClose}>
      <View testID="move-sheet">
        <Text style={styles.title}>{cover ? `Cover ${category.name}` : `Move money from ${category.name}`}</Text>
        <Text style={styles.hint}>{cover ? 'Take money from' : 'Move money to'}</Text>
        <ScrollView style={styles.list} keyboardShouldPersistTaps="handled" nestedScrollEnabled>
          {options.map((o) => (
            <Pressable
              key={o.id}
              accessibilityRole="button"
              accessibilityLabel={`${cover ? 'From' : 'To'} ${o.name}`}
              accessibilityState={{ selected: o.id === pickedId }}
              onPress={() => pick(o)}
              style={[styles.option, o.id === pickedId && styles.optionPicked]}
            >
              <Text style={styles.optionName}>{o.name}</Text>
              <Text style={styles.optionValue}>{formatMoney(o.available, 'IQD')}</Text>
            </Pressable>
          ))}
        </ScrollView>
        <Text style={styles.entry}>{formatMoney(amount, 'IQD')}</Text>
        {source && left !== null ? (
          <Text style={[styles.hint, left < 0 && { color: theme.color.overFg }]}>
            {`${source.name} will have ${formatMoney(left, 'IQD')}`}
          </Text>
        ) : null}
        <View style={styles.pad}>
          <Keypad value={digits} currency="IQD" onChange={setDigits} />
        </View>
        {error ? <Text style={[styles.hint, { color: theme.color.overFg }]}>{error}</Text> : null}
        <View style={styles.actions}>
          <Button label="Confirm" disabled={busy || !picked || amount <= 0} onPress={confirm} />
        </View>
      </View>
    </Sheet>
  );
}

const styles = StyleSheet.create({
  title: { fontFamily: theme.font.semibold, fontSize: 18, color: theme.color.ink },
  hint: { fontFamily: theme.font.regular, fontSize: 13, color: theme.color.muted, marginTop: theme.space(2) },
  list: { maxHeight: 168, marginTop: theme.space(1) },
  option: {
    minHeight: 44,
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    paddingHorizontal: theme.space(3),
    borderRadius: theme.radius.sm,
  },
  optionPicked: { backgroundColor: theme.color.chip },
  optionName: { fontFamily: theme.font.regular, fontSize: 15, color: theme.color.ink },
  optionValue: { fontFamily: theme.font.semibold, fontSize: 14, color: theme.color.ink2, fontVariant: ['tabular-nums'] },
  entry: {
    fontFamily: theme.font.bold,
    fontSize: 26,
    color: theme.color.ink,
    marginTop: theme.space(2),
    fontVariant: ['tabular-nums'],
  },
  pad: { marginTop: theme.space(3) },
  actions: { marginTop: theme.space(3) },
});
