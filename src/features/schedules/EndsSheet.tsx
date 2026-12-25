import React, { useState } from 'react';
import { Text, View } from 'react-native';
import { Button, Chip, LineInput, Sheet } from '../../ui/components';
import { theme } from '../../ui/theme';
import { DatePickerSheet } from '../transactions/DatePickerSheet';
import type { Ends } from './repeatDraft';
import { sheetStyles } from './RepeatSheet';

/** Ends: Never, On a date (calendar, opening on the current end or the first date) or After N times. */
export function EndsSheet({
  ends,
  startDate,
  onPick,
  onClose,
}: {
  ends: Ends;
  startDate: string;
  onPick: (ends: Ends) => void;
  onClose: () => void;
}) {
  const [step, setStep] = useState<'menu' | 'date' | 'count'>(ends.kind === 'count' ? 'count' : 'menu');
  const [text, setText] = useState(ends.kind === 'count' ? String(ends.count) : '');
  const count = /^\d{1,4}$/.test(text.trim()) ? Number(text.trim()) : 0;

  if (step === 'date')
    return (
      <DatePickerSheet
        date={ends.kind === 'date' ? ends.date : startDate}
        onPick={(date) => onPick({ kind: 'date', date })}
        onClose={onClose}
      />
    );
  return (
    <Sheet visible onClose={onClose}>
      <View testID="ends-sheet" style={sheetStyles.body}>
        <Text style={sheetStyles.title}>Ends</Text>
        <View style={sheetStyles.chips}>
          <Chip label="Never" selected={ends.kind === 'never' && step === 'menu'} onPress={() => onPick({ kind: 'never' })} />
          <Chip label="On a date" selected={ends.kind === 'date' && step === 'menu'} onPress={() => setStep('date')} />
          <Chip label="After N times" selected={step === 'count'} onPress={() => setStep('count')} />
        </View>
        {step === 'count' ? (
          <View style={sheetStyles.section}>
            <View style={sheetStyles.row}>
              <Text style={sheetStyles.label}>After</Text>
              <LineInput
                accessibilityLabel="Times"
                value={text}
                onChangeText={setText}
                keyboardType="number-pad"
                maxLength={4}
                placeholder="12"
                placeholderTextColor={theme.color.muted}
                style={sheetStyles.input}
              />
              <Text style={sheetStyles.label}>times</Text>
            </View>
            <Button label="Done" disabled={count < 1} onPress={() => onPick({ kind: 'count', count })} />
          </View>
        ) : null}
      </View>
    </Sheet>
  );
}
