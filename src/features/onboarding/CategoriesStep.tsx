import React from 'react';
import { Pressable, StyleSheet, Text, View } from 'react-native';
import { Chip } from '../../ui/components';
import { theme } from '../../ui/theme';
import { CHOOSABLE_GROUPS, type OnboardingDraft } from './draft';
import { StepFrame } from './StepFrame';

export function CategoriesStep({
  draft,
  onChange,
  onBack,
  onNext,
}: {
  draft: OnboardingDraft;
  onChange: (selected: string[]) => void;
  onBack: () => void;
  onNext: () => void;
}) {
  const selected = new Set(draft.selectedCategories);
  const toggle = (names: string[], on: boolean) => {
    const next = new Set(selected);
    for (const n of names) on ? next.add(n) : next.delete(n);
    // Keep the starter order.
    onChange(CHOOSABLE_GROUPS.flatMap((g) => g.categories).filter((n) => next.has(n)));
  };
  return (
    <StepFrame
      step={4}
      title="Categories"
      subtitle="Tap to untick the ones you don't need. You can change them any time."
      onBack={onBack}
      onNext={onNext}
    >
      {CHOOSABLE_GROUPS.map((g) => {
        const all = g.categories.every((c) => selected.has(c));
        return (
          <View key={g.group} style={styles.group}>
            <Pressable
              accessibilityRole="button"
              accessibilityLabel={`${all ? 'Untick' : 'Tick'} all in ${g.group}`}
              onPress={() => toggle(g.categories, !all)}
              style={styles.header}
            >
              <Text style={styles.headerText}>{g.group}</Text>
            </Pressable>
            <View style={styles.chips}>
              {g.categories.map((c) => (
                <Chip key={c} label={c} selected={selected.has(c)} onPress={() => toggle([c], !selected.has(c))} />
              ))}
            </View>
          </View>
        );
      })}
    </StepFrame>
  );
}

const styles = StyleSheet.create({
  group: { marginTop: theme.space(4) },
  header: { minHeight: 44, justifyContent: 'center' },
  headerText: { fontFamily: theme.font.semibold, fontSize: 15, color: theme.color.ink },
  chips: { flexDirection: 'row', flexWrap: 'wrap', gap: theme.space(2) },
});
