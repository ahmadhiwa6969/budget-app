import React, { useState } from 'react';
import { StyleSheet, Text, View } from 'react-native';
import { REPEAT_PRESETS } from '../../domain/schedule';
import type { ScheduleRule } from '../../domain/types';
import { Button, Chip, LineInput, Sheet } from '../../ui/components';
import { theme } from '../../ui/theme';

type Unit = 'day' | 'week' | 'month';
const UNITS: { freq: Unit; label: string }[] = [
  { freq: 'day', label: 'days' },
  { freq: 'week', label: 'weeks' },
  { freq: 'month', label: 'months' },
];

const sameRule = (a: ScheduleRule | null, b: ScheduleRule) => !!a && a.freq === b.freq && a.every === b.every;
const isPreset = (rule: ScheduleRule | null) => !!rule && REPEAT_PRESETS.some((p) => sameRule(rule, p.rule));

/** A custom rule as unit + count (a yearly rule reads as months). */
function customOf(rule: ScheduleRule | null): { freq: Unit; text: string } {
  if (!rule) return { freq: 'day', text: '' };
  if (rule.freq === 'year') return { freq: 'month', text: String(rule.every * 12) };
  return { freq: rule.freq, text: String(rule.every) };
}

/** Never (unless `allowNever` is false), the presets, or Custom: every N days / weeks / months (1–99). */
export function RepeatSheet({
  rule,
  allowNever = true,
  onPick,
  onClose,
}: {
  rule: ScheduleRule | null;
  allowNever?: boolean;
  onPick: (rule: ScheduleRule | null) => void;
  onClose: () => void;
}) {
  const [custom, setCustom] = useState(() => rule !== null && !isPreset(rule));
  const [unit, setUnit] = useState<Unit>(() => customOf(rule).freq);
  const [text, setText] = useState(() => customOf(rule).text);
  const every = /^\d{1,2}$/.test(text.trim()) ? Number(text.trim()) : 0;
  const valid = every >= 1 && every <= 99;
  return (
    <Sheet visible onClose={onClose}>
      <View testID="repeat-sheet" style={sheetStyles.body}>
        <Text style={sheetStyles.title}>Repeat</Text>
        <View style={sheetStyles.chips}>
          {allowNever ? <Chip label="Never" selected={rule === null && !custom} onPress={() => onPick(null)} /> : null}
          {REPEAT_PRESETS.map((p) => (
            <Chip key={p.label} label={p.label} selected={!custom && sameRule(rule, p.rule)} onPress={() => onPick(p.rule)} />
          ))}
          <Chip label="Custom" selected={custom} onPress={() => setCustom(true)} />
        </View>
        {custom ? (
          <View style={sheetStyles.section}>
            <View style={sheetStyles.row}>
              <Text style={sheetStyles.label}>Every</Text>
              <LineInput
                accessibilityLabel="Every"
                value={text}
                onChangeText={setText}
                keyboardType="number-pad"
                maxLength={2}
                placeholder="1"
                placeholderTextColor={theme.color.muted}
                style={sheetStyles.input}
              />
            </View>
            <View style={sheetStyles.chips}>
              {UNITS.map((u) => (
                <Chip key={u.freq} label={u.label} selected={unit === u.freq} onPress={() => setUnit(u.freq)} />
              ))}
            </View>
            <Text style={sheetStyles.hint}>From 1 to 99.</Text>
            <Button label="Done" disabled={!valid} onPress={() => onPick({ freq: unit, every })} />
          </View>
        ) : null}
      </View>
    </Sheet>
  );
}

/** Shared by the Repeat and Ends sheets. */
export const sheetStyles = StyleSheet.create({
  body: { gap: theme.space(3) },
  section: { gap: theme.space(2.5) },
  title: { fontFamily: theme.font.semibold, fontSize: 18, color: theme.color.ink },
  chips: { flexDirection: 'row', flexWrap: 'wrap', gap: theme.space(1.5) },
  row: { flexDirection: 'row', alignItems: 'center', gap: theme.space(3) },
  label: { fontFamily: theme.font.medium, fontSize: 14, color: theme.color.ink2 },
  hint: { fontFamily: theme.font.regular, fontSize: 12, color: theme.color.muted },
  input: {
    minHeight: 44,
    minWidth: 72,
    borderWidth: 1,
    borderColor: theme.color.line,
    borderRadius: theme.radius.sm,
    paddingHorizontal: theme.space(3),
    fontFamily: theme.font.semibold,
    fontSize: 16,
    color: theme.color.ink,
    textAlign: 'center',
  },
});
