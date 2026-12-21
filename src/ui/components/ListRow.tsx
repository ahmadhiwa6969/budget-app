import React from 'react';
import { Pressable, StyleSheet, Text, View } from 'react-native';
import { theme } from '../theme';

export function ListRow({
  title,
  subtitle,
  right,
  onPress,
  accessibilityLabel,
  disabled = false,
}: {
  title: string;
  subtitle?: string;
  right?: React.ReactNode;
  onPress?: () => void;
  /** Accessible name; defaults to the row's text. */
  accessibilityLabel?: string;
  /** Shown but not pressable (only meaningful with onPress). */
  disabled?: boolean;
}) {
  return (
    <Pressable
      accessibilityRole={onPress ? 'button' : undefined}
      accessibilityLabel={accessibilityLabel}
      accessibilityState={onPress && disabled ? { disabled: true } : undefined}
      disabled={!onPress || disabled}
      onPress={onPress}
      style={[styles.row, onPress && disabled && styles.disabled]}
    >
      <View style={styles.left}>
        <Text style={styles.title}>{title}</Text>
        {subtitle ? <Text style={styles.subtitle}>{subtitle}</Text> : null}
      </View>
      {right}
    </Pressable>
  );
}

const styles = StyleSheet.create({
  row: {
    minHeight: 56,
    flexDirection: 'row',
    alignItems: 'center',
    gap: theme.space(3),
    paddingHorizontal: theme.space(4),
    paddingVertical: theme.space(2.5),
    backgroundColor: theme.color.surface,
    borderBottomWidth: StyleSheet.hairlineWidth,
    borderBottomColor: theme.color.line,
  },
  disabled: { opacity: 0.5 },
  left: { flex: 1 },
  title: { fontFamily: theme.font.medium, fontSize: 15, color: theme.color.ink },
  subtitle: { fontFamily: theme.font.regular, fontSize: 12, color: theme.color.muted, marginTop: 2 },
});
