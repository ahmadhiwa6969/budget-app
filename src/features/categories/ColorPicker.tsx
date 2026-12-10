import React from 'react';
import { Pressable, StyleSheet, View } from 'react-native';
import { theme } from '../../ui/theme';

export function ColorPicker({ value, onChange }: { value: string | null; onChange: (color: string | null) => void }) {
  return (
    <View style={styles.row}>
      {theme.categoryColors.map((hex) => {
        const selected = value?.toLowerCase() === hex.toLowerCase();
        return (
          <Pressable
            key={hex}
            accessibilityRole="button"
            accessibilityLabel={`Colour ${hex}`}
            accessibilityState={{ selected }}
            style={[styles.ring, selected && styles.ringSelected]}
            onPress={() => onChange(selected ? null : hex)}
          >
            <View style={[styles.dot, { backgroundColor: hex }]} />
          </Pressable>
        );
      })}
    </View>
  );
}

const styles = StyleSheet.create({
  row: { flexDirection: 'row', flexWrap: 'wrap', gap: theme.space(2) },
  ring: {
    width: 48,
    height: 48,
    borderRadius: 24,
    borderWidth: 2,
    borderColor: 'transparent',
    alignItems: 'center',
    justifyContent: 'center',
  },
  ringSelected: { borderColor: theme.color.ink },
  dot: { width: 30, height: 30, borderRadius: 15 },
});
