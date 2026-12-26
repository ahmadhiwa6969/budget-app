import Feather from '@expo/vector-icons/Feather';
import React from 'react';
import { Pressable, StyleSheet, Text, View } from 'react-native';
import { theme } from '../../ui/theme';
import type { Selection } from './useSelection';

/** Takes the place of a list's header while payments are chosen. */
export function SelectionHeader({ selection }: { selection: Selection }) {
  const { chosen, isAll, isLocked } = selection;
  return (
    <View style={styles.row}>
      <Pressable
        accessibilityRole="button"
        accessibilityLabel="Close selection"
        accessibilityState={{ disabled: isLocked }}
        disabled={isLocked}
        onPress={selection.end}
        style={[styles.close, isLocked && styles.off]}
      >
        <Feather name="x" size={24} color={theme.color.ink2} />
      </Pressable>
      <Text accessibilityRole="header" accessibilityLiveRegion="polite" style={styles.title}>
        {`${chosen.length} selected`}
      </Text>
      <TextButton label="Select all" disabled={isAll || isLocked} onPress={selection.all} />
    </View>
  );
}

/** Starts choosing, in a list's own header. */
export const SelectButton = ({ selection }: { selection: Selection }) => <TextButton label="Select" onPress={() => selection.start()} />;

function TextButton({ label, onPress, disabled = false }: { label: string; onPress: () => void; disabled?: boolean }) {
  return (
    <Pressable
      accessibilityRole="button"
      accessibilityLabel={label}
      accessibilityState={{ disabled }}
      disabled={disabled}
      onPress={onPress}
      style={[styles.button, disabled && styles.off]}
    >
      <Text style={styles.label}>{label}</Text>
    </Pressable>
  );
}

const styles = StyleSheet.create({
  // As high as the headers that it replaces, so that the list stays where it is.
  row: { flexDirection: 'row', alignItems: 'center', paddingHorizontal: theme.space(2), paddingTop: theme.space(5), paddingBottom: theme.space(1) },
  close: { width: 44, height: 44, alignItems: 'center', justifyContent: 'center' },
  title: { flex: 1, fontFamily: theme.font.semibold, fontSize: 20, color: theme.color.ink, marginLeft: theme.space(1), fontVariant: ['tabular-nums'] },
  button: { minHeight: 44, minWidth: 44, paddingHorizontal: theme.space(3), alignItems: 'center', justifyContent: 'center' },
  label: { fontFamily: theme.font.semibold, fontSize: 15, color: theme.color.accent },
  off: { opacity: 0.4 },
});
