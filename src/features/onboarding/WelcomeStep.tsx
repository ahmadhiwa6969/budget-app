import React from 'react';
import { StyleSheet, Text, View } from 'react-native';
import { theme } from '../../ui/theme';
import { StepFrame } from './StepFrame';

const RULES = [
  { title: 'Give every dinar a job', body: 'Each dinar you have gets a purpose before you spend it.' },
  { title: 'Plan for big expenses', body: 'Set money aside a little at a time for bills and things that come up.' },
  { title: 'Roll with the punches', body: 'When you overspend in one place, move money from another and carry on.' },
  { title: 'Age your money', body: 'Spend money that is a month old, not the money you just received.' },
];

export function WelcomeStep({ onNext }: { onNext: () => void }) {
  return (
    <StepFrame step={1} title="Welcome" subtitle="Four simple rules run this whole app." onNext={onNext}>
      {RULES.map((r, i) => (
        <View key={r.title} style={styles.rule}>
          <Text style={styles.num}>{i + 1}</Text>
          <View style={styles.text}>
            <Text style={styles.title}>{r.title}</Text>
            <Text style={styles.body}>{r.body}</Text>
          </View>
        </View>
      ))}
    </StepFrame>
  );
}

const styles = StyleSheet.create({
  rule: {
    flexDirection: 'row',
    gap: theme.space(3),
    backgroundColor: theme.color.surface,
    borderRadius: theme.radius.md,
    padding: theme.space(4),
    marginTop: theme.space(3),
  },
  num: { fontFamily: theme.font.bold, fontSize: 18, color: theme.color.accent, width: 20 },
  text: { flex: 1 },
  title: { fontFamily: theme.font.semibold, fontSize: 16, color: theme.color.ink },
  body: { fontFamily: theme.font.regular, fontSize: 14, color: theme.color.muted, marginTop: 2 },
});
