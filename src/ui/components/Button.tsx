import React from 'react';
import { Pressable, StyleSheet, Text } from 'react-native';
import { theme } from '../theme';

export type ButtonVariant = 'primary' | 'dark' | 'chip' | 'ghost';

const VARIANTS: Record<ButtonVariant, { bg: string; fg: string }> = {
  primary: { bg: theme.color.accent, fg: theme.color.onAccent },
  dark: { bg: theme.color.ink, fg: theme.color.surface },
  chip: { bg: theme.color.chip, fg: theme.color.ink },
  ghost: { bg: 'transparent', fg: theme.color.accent },
};

export function Button({
  variant = 'primary',
  onPress,
  label,
  accessibilityLabel = label,
  disabled,
}: {
  variant?: ButtonVariant;
  onPress: () => void;
  label: string;
  /** Accessible name when the visible label needs context (default: `label`). */
  accessibilityLabel?: string;
  disabled?: boolean;
}) {
  const v = VARIANTS[variant];
  return (
    <Pressable
      accessibilityRole="button"
      accessibilityLabel={accessibilityLabel}
      accessibilityState={{ disabled: !!disabled }}
      disabled={disabled}
      onPress={onPress}
      style={[styles.btn, { backgroundColor: v.bg }, disabled && styles.disabled]}
    >
      <Text style={[styles.label, { color: v.fg }]}>{label}</Text>
    </Pressable>
  );
}

const styles = StyleSheet.create({
  btn: {
    minHeight: 48,
    minWidth: 44,
    borderRadius: theme.radius.md,
    paddingHorizontal: theme.space(5),
    alignItems: 'center',
    justifyContent: 'center',
  },
  label: { fontFamily: theme.font.semibold, fontSize: 15, textAlign: 'center' },
  disabled: { opacity: 0.5 },
});
