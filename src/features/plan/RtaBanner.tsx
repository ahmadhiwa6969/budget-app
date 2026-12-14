import React from 'react';
import { Pressable, StyleSheet, Text, View } from 'react-native';
import { formatMoney } from '../../domain/money';
import { theme } from '../../ui/theme';

export function RtaBanner({
  readyToAssign,
  needed,
  onAssign,
  onExplain,
}: {
  readyToAssign: number;
  needed: number;
  onAssign: () => void;
  onExplain: () => void;
}) {
  const over = readyToAssign < 0;
  const fg = over ? theme.color.overFg : theme.color.onHero;
  return (
    <View style={[styles.banner, { backgroundColor: over ? theme.color.overBg : theme.color.hero }]}>
      <Pressable
        accessibilityRole="button"
        accessibilityLabel={`${over ? 'Assigned too much' : 'Ready to Assign'}, ${formatMoney(readyToAssign, 'IQD', { withCode: true })}`}
        accessibilityHint="Shows where your money is"
        onPress={onExplain}
        style={styles.text}
      >
        <Text style={[styles.label, { color: fg }]}>
          {over ? 'Assigned too much — take some back' : 'Ready to Assign'}
        </Text>
        <Text testID="rta-amount" style={[styles.amount, { color: fg }]}>{formatMoney(readyToAssign, 'IQD', { withCode: true })}</Text>
        {!over && needed > 0 ? (
          <Text style={[styles.sub, { color: fg }]}>{`Needed this month: ${formatMoney(needed, 'IQD')}`}</Text>
        ) : null}
        <Text style={[styles.sub, styles.link, { color: fg }]}>{"Where's my money? ›"}</Text>
      </Pressable>
      {readyToAssign > 0 ? (
        <Pressable accessibilityRole="button" accessibilityLabel="Assign" onPress={onAssign} style={styles.button}>
          <Text style={styles.buttonText}>Assign</Text>
        </Pressable>
      ) : null}
    </View>
  );
}

const styles = StyleSheet.create({
  banner: {
    marginHorizontal: theme.space(4),
    paddingHorizontal: theme.space(4.5),
    paddingVertical: theme.space(4),
    borderRadius: 16,
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    gap: theme.space(3),
  },
  text: { flex: 1 },
  label: { fontFamily: theme.font.semibold, fontSize: 13 },
  amount: { fontFamily: theme.font.bold, fontSize: 26, marginTop: 2, fontVariant: ['tabular-nums'] },
  sub: { fontFamily: theme.font.regular, fontSize: 12, marginTop: 4, opacity: 0.85, fontVariant: ['tabular-nums'] },
  link: { textDecorationLine: 'underline', opacity: 1 },
  button: {
    minHeight: 44,
    minWidth: 44,
    paddingHorizontal: theme.space(4),
    borderRadius: theme.radius.sm,
    backgroundColor: theme.color.heroButton,
    alignItems: 'center',
    justifyContent: 'center',
  },
  buttonText: { fontFamily: theme.font.semibold, fontSize: 14, color: theme.color.heroButtonFg },
});
