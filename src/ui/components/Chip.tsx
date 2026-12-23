import React from 'react';
import { Pressable, StyleSheet, Text, View } from 'react-native';
import { theme } from '../theme';

export function Chip({
  selected,
  onPress,
  label,
  detail,
  accessibilityLabel,
  compact,
}: {
  selected?: boolean;
  onPress: () => void;
  label: string;
  /** Shown whole after the label, which is then cut off when it is long (empty: only that). */
  detail?: string;
  accessibilityLabel?: string;
  /** Narrow, growing to share a row evenly (a few choices that should all fit on one line). */
  compact?: boolean;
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
      style={[styles.chip, compact && styles.compact, selected && styles.selected]}
    >
      {detail === undefined ? (
        <Text style={[styles.label, selected && styles.labelSelected]}>{label}</Text>
      ) : (
        <View style={styles.parts}>
          <Text numberOfLines={1} style={[styles.label, styles.cut, selected && styles.labelSelected]}>
            {label}
          </Text>
          {detail ? <Text style={[styles.label, selected && styles.labelSelected]}>{detail}</Text> : null}
        </View>
      )}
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
  compact: { flexGrow: 1, paddingHorizontal: theme.space(1.5) },
  selected: { backgroundColor: theme.color.ink },
  label: { fontFamily: theme.font.medium, fontSize: 14, color: theme.color.ink2 },
  parts: { flexDirection: 'row', alignItems: 'center' },
  cut: { maxWidth: 180 },
  labelSelected: { color: theme.color.surface },
});
