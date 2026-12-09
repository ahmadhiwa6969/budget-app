import React from 'react';
import { Pressable, StyleSheet, Text, View } from 'react-native';
import { theme } from '../theme';

const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];

function shift(month: string, delta: number): string {
  const [y, m] = month.split('-').map(Number);
  const idx = y * 12 + (m - 1) + delta;
  const ny = Math.floor(idx / 12);
  return `${ny}-${String((idx % 12) + 1).padStart(2, '0')}`;
}

export function MonthSwitcher({ month, onChange }: { month: string; onChange: (m: string) => void }) {
  const [y, m] = month.split('-').map(Number);
  return (
    <View style={styles.row}>
      <Pressable
        accessibilityRole="button"
        accessibilityLabel="Previous month"
        style={styles.arrow}
        onPress={() => onChange(shift(month, -1))}
      >
        <Text style={styles.arrowText}>‹</Text>
      </Pressable>
      <Text style={styles.label}>{`${MONTHS[m - 1]} ${y}`}</Text>
      <Pressable
        accessibilityRole="button"
        accessibilityLabel="Next month"
        style={styles.arrow}
        onPress={() => onChange(shift(month, 1))}
      >
        <Text style={styles.arrowText}>›</Text>
      </Pressable>
    </View>
  );
}

const styles = StyleSheet.create({
  row: { flexDirection: 'row', alignItems: 'center', justifyContent: 'center', gap: theme.space(2) },
  arrow: { width: 44, height: 44, alignItems: 'center', justifyContent: 'center' },
  arrowText: { fontFamily: theme.font.medium, fontSize: 24, color: theme.color.ink2 },
  label: {
    fontFamily: theme.font.semibold,
    fontSize: 16,
    color: theme.color.ink,
    minWidth: 96,
    textAlign: 'center',
  },
});
