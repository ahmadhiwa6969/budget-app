import React from 'react';
import { StyleSheet, Text, View } from 'react-native';
import { Button, KeyboardScrollView, KeyboardSpace, useScreenKeyboard } from '../../ui/components';
import { theme } from '../../ui/theme';

export const STEP_COUNT = 6;

/** Shared layout for the onboarding steps: progress, title, scrolling body, Back / next buttons. */
export function StepFrame({
  step,
  title,
  subtitle,
  children,
  onBack,
  onNext,
  nextLabel = 'Continue',
  nextDisabled,
  error,
}: {
  step: number;
  title: string;
  subtitle?: string;
  children: React.ReactNode;
  onBack?: () => void;
  onNext: () => void;
  nextLabel?: string;
  nextDisabled?: boolean;
  error?: string | null;
}) {
  // Too little room for all of it while typing: Android would scroll to the field, and cut the top off.
  const { isTight } = useScreenKeyboard();
  return (
    <KeyboardSpace style={styles.root}>
      <KeyboardScrollView contentContainerStyle={[styles.body, isTight && styles.tightBody]}>
        <Text style={[styles.progress, isTight && styles.hidden]}>{`Step ${step} of ${STEP_COUNT}`}</Text>
        <View style={[styles.dots, isTight && styles.hidden]}>
          {Array.from({ length: STEP_COUNT }, (_, i) => (
            <View key={i} style={[styles.dot, i < step && styles.dotOn]} />
          ))}
        </View>
        <Text accessibilityRole="header" style={[styles.title, isTight && styles.tightTitle]}>
          {title}
        </Text>
        {subtitle ? <Text style={styles.subtitle}>{subtitle}</Text> : null}
        {children}
      </KeyboardScrollView>
      <View style={styles.footer}>
        {error ? <Text style={styles.error}>{error}</Text> : null}
        <View style={styles.buttons}>
          {onBack ? <Button variant="chip" label="Back" onPress={onBack} /> : null}
          <View style={styles.grow}>
            <Button label={nextLabel} onPress={onNext} disabled={nextDisabled} />
          </View>
        </View>
      </View>
    </KeyboardSpace>
  );
}

export const stepStyles = StyleSheet.create({
  card: {
    backgroundColor: theme.color.surface,
    borderRadius: theme.radius.lg,
    overflow: 'hidden',
    marginTop: theme.space(4),
  },
  input: {
    minHeight: 48,
    borderRadius: theme.radius.md,
    backgroundColor: theme.color.surface,
    borderWidth: 1,
    borderColor: theme.color.line,
    paddingHorizontal: theme.space(4),
    fontFamily: theme.font.medium,
    fontSize: 16,
    color: theme.color.ink,
    marginTop: theme.space(4),
  },
  caption: { fontFamily: theme.font.regular, fontSize: 13, color: theme.color.muted, marginTop: theme.space(2) },
});

const styles = StyleSheet.create({
  root: { flex: 1, backgroundColor: theme.color.bg },
  body: { padding: theme.space(5), paddingTop: theme.space(10) },
  tightBody: { paddingTop: theme.space(3), paddingBottom: theme.space(2) },
  tightTitle: { marginTop: 0 },
  hidden: { display: 'none' },
  progress: { fontFamily: theme.font.medium, fontSize: 13, color: theme.color.muted },
  dots: { flexDirection: 'row', gap: theme.space(1.5), marginTop: theme.space(2) },
  dot: { height: 4, flex: 1, borderRadius: 2, backgroundColor: theme.color.line },
  dotOn: { backgroundColor: theme.color.accent },
  title: { fontFamily: theme.font.bold, fontSize: 28, color: theme.color.ink, marginTop: theme.space(6) },
  subtitle: { fontFamily: theme.font.regular, fontSize: 15, color: theme.color.ink2, marginTop: theme.space(2) },
  footer: { padding: theme.space(5), gap: theme.space(3) },
  buttons: { flexDirection: 'row', gap: theme.space(3) },
  grow: { flex: 1 },
  error: { fontFamily: theme.font.medium, fontSize: 14, color: theme.color.overFg },
});
