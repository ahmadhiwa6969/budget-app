import Feather from '@expo/vector-icons/Feather';
import React from 'react';
import { Pressable, StyleSheet } from 'react-native';
import { theme } from '../../ui/theme';

/** An icon button at the end of a list row (move, rename, hide). */
export function Tool({
  icon,
  label,
  onPress,
  disabled,
}: {
  icon: React.ComponentProps<typeof Feather>['name'];
  label: string;
  onPress: () => void;
  disabled?: boolean;
}) {
  return (
    <Pressable
      accessibilityRole="button"
      accessibilityLabel={label}
      accessibilityState={{ disabled: !!disabled }}
      disabled={disabled}
      style={[styles.tool, disabled && styles.disabled]}
      onPress={onPress}
    >
      <Feather name={icon} size={18} color={theme.color.ink2} />
    </Pressable>
  );
}

const styles = StyleSheet.create({
  tool: { width: 44, height: 44, alignItems: 'center', justifyContent: 'center' },
  disabled: { opacity: 0.3 },
});
