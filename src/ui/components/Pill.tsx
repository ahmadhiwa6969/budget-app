import React from 'react';
import { StyleSheet, Text, View } from 'react-native';
import { theme } from '../theme';

export type PillStatus = 'funded' | 'under' | 'over' | 'neutral';

export function pillStatus(available: number, needed: number): PillStatus {
  if (available < 0) return 'over';
  if (needed > 0) return 'under';
  return 'funded';
}

const COLORS: Record<PillStatus, { bg: string; fg: string }> = {
  funded: { bg: theme.color.fundedBg, fg: theme.color.fundedFg },
  under: { bg: theme.color.underBg, fg: theme.color.underFg },
  over: { bg: theme.color.overBg, fg: theme.color.overFg },
  neutral: { bg: theme.color.chip, fg: theme.color.muted },
};

export function Pill({ status, children }: { status: PillStatus; children: React.ReactNode }) {
  const c = COLORS[status];
  return (
    <View style={[styles.pill, { backgroundColor: c.bg }]}>
      <Text style={[styles.text, { color: c.fg }]}>{children}</Text>
    </View>
  );
}

const styles = StyleSheet.create({
  pill: {
    alignSelf: 'flex-start',
    borderRadius: 99,
    paddingHorizontal: theme.space(2.5),
    paddingVertical: theme.space(1),
  },
  text: { fontFamily: theme.font.semibold, fontSize: 12, fontVariant: ['tabular-nums'] },
});
