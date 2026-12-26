import Feather from '@expo/vector-icons/Feather';
import React from 'react';
import { Pressable, StyleSheet, Text, View } from 'react-native';
import { theme } from '../../ui/theme';

/** Paper header for stack screens: back chevron and a title. */
export function ScreenHeader({ title, onBack, backDisabled, right }: { title: string; onBack: () => void; backDisabled?: boolean; right?: React.ReactNode }) {
  return (
    <View style={styles.row}>
      <Pressable
        accessibilityRole="button"
        accessibilityLabel="Back"
        accessibilityState={{ disabled: !!backDisabled }}
        disabled={backDisabled}
        style={[styles.back, backDisabled && styles.disabled]}
        onPress={onBack}
      >
        <Feather name="chevron-left" size={26} color={theme.color.ink2} />
      </Pressable>
      <Text accessibilityRole="header" style={styles.title}>
        {title}
      </Text>
      {right}
    </View>
  );
}

const styles = StyleSheet.create({
  row: { flexDirection: 'row', alignItems: 'center', paddingHorizontal: theme.space(2), paddingTop: theme.space(5), paddingBottom: theme.space(2) },
  back: { width: 44, height: 44, alignItems: 'center', justifyContent: 'center' },
  disabled: { opacity: 0.4 },
  title: { flex: 1, fontFamily: theme.font.semibold, fontSize: 20, color: theme.color.ink, marginLeft: theme.space(1) },
});
