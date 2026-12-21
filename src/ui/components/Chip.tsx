import React from 'react';
import { Pressable, StyleSheet, Text } from 'react-native';
import { theme } from '../theme';

export function Chip({
  selected,
  onPress,
  label,
  accessibilityLabel,
}: {
  selected?: boolean;
  onPress: () => void;
  label: string;
  accessibilityLabel?: string;
}) {
  return (
    <Pressable
      accessibilityRole="button"
      accessibilityLabel={accessibilityLabel ?? label}
      accessibilityState={{ selected: !!selected }}
      // A toggle button: native reads accessibilityState.selected; the web gets aria-pressed (the ARIA
      // state allowed on role=button; aria-selected is not).
      aria-pressed={!!selected}
      onPress={onPress}
      style={[styles.chip, selected && styles.selected]}
    >
      <Text style={[styles.label, selected && styles.labelSelected]}>{label}</Text>
    </Pressable>
  );
}

const styles = StyleSheet.create({
  chip: {
    minHeight: 44,
    borderRadius: 99,
    paddingHorizontal: theme.space(4),
    backgroundColor: theme.color.chip,
    alignItems: 'center',
    justifyContent: 'center',
  },
  selected: { backgroundColor: theme.color.ink },
  label: { fontFamily: theme.font.medium, fontSize: 14, color: theme.color.ink2 },
  labelSelected: { color: theme.color.surface },
});
