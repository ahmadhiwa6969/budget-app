import React from 'react';
import { Pressable, StyleSheet, View } from 'react-native';
import { theme } from '../../ui/theme';
import { CategoryIcon } from './CategoryIcon';
import { CATEGORY_ICONS } from './icons';

export function IconPicker({ value, onChange }: { value: string | null; onChange: (icon: string | null) => void }) {
  return (
    <View style={styles.grid}>
      {CATEGORY_ICONS.map((name) => {
        const selected = value === name;
        return (
          <Pressable
            key={name}
            accessibilityRole="button"
            accessibilityLabel={`Icon ${name}`}
            accessibilityState={{ selected }}
            style={[styles.cell, selected && styles.selected]}
            onPress={() => onChange(selected ? null : name)}
          >
            <CategoryIcon name={name} color={selected ? theme.color.surface : theme.color.ink2} />
          </Pressable>
        );
      })}
    </View>
  );
}

const styles = StyleSheet.create({
  grid: { flexDirection: 'row', flexWrap: 'wrap', gap: theme.space(2) },
  cell: {
    width: 48,
    height: 48,
    borderRadius: theme.radius.md,
    backgroundColor: theme.color.chip,
    alignItems: 'center',
    justifyContent: 'center',
  },
  selected: { backgroundColor: theme.color.ink },
});
