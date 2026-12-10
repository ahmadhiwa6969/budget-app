import React from 'react';
import { TextInput } from 'react-native';
import { theme } from '../../ui/theme';
import { StepFrame, stepStyles } from './StepFrame';

export function NameStep({
  name,
  onChange,
  onBack,
  onNext,
}: {
  name: string;
  onChange: (name: string) => void;
  onBack: () => void;
  onNext: () => void;
}) {
  return (
    <StepFrame
      step={2}
      title="Name your budget"
      subtitle="Something you will recognise, like “Home”."
      onBack={onBack}
      onNext={onNext}
      nextDisabled={name.trim() === ''}
    >
      <TextInput
        accessibilityLabel="Budget name"
        style={stepStyles.input}
        value={name}
        onChangeText={onChange}
        placeholder="Home"
        placeholderTextColor={theme.color.muted}
        autoCapitalize="words"
        maxLength={60}
      />
    </StepFrame>
  );
}
