import { useRouter } from 'expo-router';
import React from 'react';
import { ActivityIndicator, ScrollView, StyleSheet, Text, useWindowDimensions, View } from 'react-native';
import { Button, Sheet } from '../../ui/components';
import { theme } from '../../ui/theme';
import { ScreenHeader } from '../categories/ScreenHeader';
import { useSession } from '../session';
import { screen } from '../settings/styles';
import type { PreparedRestore } from './restore';
import type { Restore } from './useRestore';
import { type CompareRow, compareRows, doneLines, NO_RATE, notes, SAME_NUMBERS, warnings } from './words';

/** From here on, two amounts don't fit beside each other on a small phone. */
const LARGE_TEXT = 1.25;

/** Everything of a restore after a backup was chosen, in place of the cards. */
export function RestoreSteps({ restore }: { restore: Restore }) {
  const router = useRouter();
  const { cloud } = useSession();
  const { step, isLocked, giveUp } = restore;
  const leave = () => {
    if (!restore.back()) router.back();
  };

  let body: React.ReactNode = null;
  if (step.name === 'busy')
    body = (
      <View testID="restore-busy" accessibilityLiveRegion="polite" style={screen.card}>
        <Text style={screen.title}>{step.title}</Text>
        <Text style={screen.muted}>
          {step.locked ? 'This can take a minute, and the screen may stand still. Keep the app open.' : 'A big budget takes a little longer.'}
        </Text>
        <ActivityIndicator style={styles.spinner} color={theme.color.accent} />
      </View>
    );
  else if (step.name === 'failed')
    body = (
      <View testID="restore-failed" accessibilityLiveRegion="polite" style={screen.card}>
        <Text style={screen.title}>{step.error}</Text>
        {step.again ? <Button variant="dark" label={step.again.label} busy={restore.isPicking} onPress={step.again.go} /> : null}
        <Button variant="ghost" label="Cancel" disabled={restore.isPicking} onPress={giveUp} />
      </View>
    );
  else if (step.name === 'done')
    body = (
      <>
        <View testID="restore-done" accessibilityLiveRegion="polite" style={screen.card}>
          <Text style={screen.title}>Your budget was replaced.</Text>
          {doneLines(step.restore, cloud).map((line) => (
            <Text key={line} style={screen.text}>
              {line}
            </Text>
          ))}
        </View>
        <Button label="Done" onPress={leave} />
      </>
    );
  else if (step.name === 'compare')
    body = (
      <>
        <Comparison restore={step.restore} />
        {step.error ? (
          <Text accessibilityLiveRegion="polite" style={[screen.error, styles.error]}>
            {step.error}
          </Text>
        ) : null}
        <View style={styles.buttons}>
          <Button label="Use this backup" onPress={restore.save} />
          <Button variant="ghost" label="Cancel" onPress={giveUp} />
        </View>
      </>
    );

  return (
    <View style={screen.root}>
      <ScreenHeader title="Restore a backup" onBack={leave} backDisabled={isLocked} />
      {/* Each step starts at its top. */}
      <ScrollView key={step.name} contentContainerStyle={screen.body}>
        {body}
      </ScrollView>
      <Sheet visible={step.name === 'compare' && step.isAsking} onClose={giveUp}>
        <View testID="restore-confirm">
          <Text style={styles.question}>Replace your budget?</Text>
          <Text style={styles.sheetText}>
            Everything in the app now is replaced by the backup, on all your devices. A copy of the present budget is kept on this phone.
          </Text>
          <View style={styles.buttons}>
            <Button variant="dark" label="Replace budget" onPress={restore.replace} />
            <Button variant="ghost" label="Cancel" onPress={giveUp} />
          </View>
        </View>
      </Sheet>
    </View>
  );
}

function Comparison({ restore }: { restore: PreparedRestore }) {
  const isLarge = useWindowDimensions().fontScale >= LARGE_TEXT;
  const rows = compareRows(restore);
  const warned = warnings(restore);
  const noted = notes(restore);
  const isRateMissing = restore.file.missingRate || restore.app.missingRate;
  const isSame = !rows.some((r) => r.isDifferent) && restore.file.missingRate === restore.app.missingRate;
  return (
    <>
      <View testID="restore-compare" style={[screen.card, styles.table]}>
        {isLarge ? null : (
          <View style={[styles.sides, styles.heads]}>
            <Text style={[styles.head, styles.side]}>In the file</Text>
            <Text style={[styles.head, styles.side]}>In the app now</Text>
          </View>
        )}
        {rows.map((row) => (
          <Row key={row.label} row={row} isLarge={isLarge} />
        ))}
        {isRateMissing ? <Text style={[screen.muted, styles.under]}>{NO_RATE}</Text> : null}
        {isSame ? <Text style={[screen.title, styles.under]}>{SAME_NUMBERS}</Text> : null}
      </View>
      {warned.length > 0 ? (
        <View testID="restore-warnings" style={styles.warnings}>
          {warned.map((line) => (
            <Text key={line} style={styles.warning}>
              {line}
            </Text>
          ))}
        </View>
      ) : null}
      {noted.map((line) => (
        <Text key={line} style={screen.text}>
          {line}
        </Text>
      ))}
    </>
  );
}

function Row({ row, isLarge }: { row: CompareRow; isLarge: boolean }) {
  const value = [styles.value, row.isDifferent && styles.different];
  return (
    <View
      accessible
      accessibilityLabel={`${row.label}: ${row.file} in the file, ${row.app} in the app now${row.isDifferent ? ', different' : ''}`}
      style={[styles.row, row.isDifferent && styles.marked]}
    >
      <Text style={[styles.label, isLarge && styles.head]}>{row.label}</Text>
      {isLarge ? (
        <>
          <Text style={styles.label}>In the file</Text>
          <Text style={value}>{row.file}</Text>
          <Text style={styles.label}>In the app now</Text>
          <Text style={value}>{row.app}</Text>
        </>
      ) : (
        <View style={styles.sides}>
          <Text style={[value, styles.side]}>{row.file}</Text>
          <Text style={[value, styles.side]}>{row.app}</Text>
        </View>
      )}
    </View>
  );
}

const styles = StyleSheet.create({
  spinner: { alignSelf: 'flex-start', marginTop: theme.space(2) },
  buttons: { gap: theme.space(2) },
  error: { fontSize: 15 },
  table: { padding: 0, gap: 0, overflow: 'hidden', paddingBottom: theme.space(2) },
  sides: { flexDirection: 'row', gap: theme.space(3) },
  side: { flex: 1, minWidth: 0 },
  heads: { paddingHorizontal: theme.space(4), paddingTop: theme.space(3), paddingBottom: theme.space(1) },
  head: { fontFamily: theme.font.semibold, fontSize: 14, color: theme.color.ink },
  row: { paddingHorizontal: theme.space(4), paddingVertical: theme.space(1.5) },
  marked: { backgroundColor: theme.color.chip },
  label: { fontFamily: theme.font.regular, fontSize: 12, color: theme.color.muted },
  value: { fontFamily: theme.font.regular, fontSize: 15, color: theme.color.ink2 },
  different: { fontFamily: theme.font.bold, color: theme.color.ink },
  under: { paddingHorizontal: theme.space(4), paddingTop: theme.space(2) },
  warnings: { backgroundColor: theme.color.underBg, borderRadius: theme.radius.md, padding: theme.space(4), gap: theme.space(3) },
  warning: { fontFamily: theme.font.medium, fontSize: 14, color: theme.color.underFg },
  question: { fontFamily: theme.font.semibold, fontSize: 18, color: theme.color.ink, marginBottom: theme.space(2) },
  sheetText: { fontFamily: theme.font.regular, fontSize: 15, color: theme.color.ink2, marginBottom: theme.space(4) },
});
