import { usePathname, useSegments } from 'expo-router';
import React, { useEffect, useState, useSyncExternalStore } from 'react';
import { AccessibilityInfo, ActivityIndicator, Platform, Pressable, StyleSheet, Text, View } from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { NOT_ITS_PHOTOS, NOT_THEIR_PHOTOS } from '../../data/deletion';
import { useKeyboardLift } from '../../ui/components/KeyboardSpace';
import { theme } from '../../ui/theme';
import { useWideLayout } from '../shell/useWideLayout';
import { bottomCover, closeUndo, currentUndo, setUndoHeight, takeUndo, type UndoState, type UndoWords, watchUndo } from './undoOffer';

const GAP = theme.space(3);
/** As the tab bar draws itself: this high, or 49 above the phone's navigation bar. */
const TAB_BAR = { min: 56, aboveInset: 49 };
/** Plan's Add button, with the space below it. */
const ADD_BUTTON = theme.space(5) + 56;

export const BROUGHT_BACK = 'Payment brought back.';
const ONE_DELETED: UndoWords = { done: 'Payment deleted', back: BROUGHT_BACK, failed: "The payment couldn't be brought back." };

function wordsOf({ state, message, isEarlier, words = ONE_DELETED }: UndoState): string {
  if (state === 'refused') return message!;
  if (state !== 'failed') return words.done;
  // Any other error can be the database's own, with the values of the row.
  if (message === NOT_ITS_PHOTOS || message === NOT_THEIR_PHOTOS) return message;
  return isEarlier ? words.failed.replace('The ', 'The earlier ') : words.failed;
}

const isWeb = Platform.OS === 'web';
const say = (text: string) => {
  if (!isWeb) AccessibilityInfo.announceForAccessibility(text); // a browser reads the live region below
};

/** Offers to undo the last action that can be undone, above whatever is at the bottom of the screen in front. Goes last in the app, over the screens. */
export function UndoBar() {
  const offer = useSyncExternalStore(watchUndo, currentUndo, () => null);
  const insets = useSafeAreaInsets();
  const lift = useKeyboardLift();
  const isWide = useWideLayout();
  const path = usePathname();
  const isInTabs = (useSegments() as string[])[0] === '(tabs)';
  const cover = useSyncExternalStore(watchUndo, bottomCover, () => 0);
  const [back, setBack] = useState<string | null>(null);
  // The next payment's form needs its whole height, and Save is at the bottom of it.
  const shown = path === '/add' ? null : offer;

  const text = shown && wordsOf(shown);
  const state = shown?.state;
  // Each state is an object of its own, so that a second deletion is read out too.
  useEffect(() => {
    if (!shown || shown.state === 'undoing') return;
    setBack(null);
    say(shown.state === 'offered' ? `${wordsOf(shown)}. Undo is at the bottom of the screen.` : wordsOf(shown));
  }, [shown]);
  const isShown = shown !== null;
  useEffect(() => (isShown ? () => setUndoHeight(0) : undefined), [isShown]);
  const undo = async () => {
    const words = currentUndo()?.words ?? ONE_DELETED;
    if (!(await takeUndo())) return;
    setBack(words.back);
    say(words.back);
  };

  const tabBar = isInTabs && !isWide ? Math.max(TAB_BAR.aboveInset + insets.bottom, TAB_BAR.min) : insets.bottom;
  const covered = Math.max(tabBar + (path === '/plan' ? ADD_BUTTON : 0), lift > 0 ? lift + insets.bottom : 0);
  return (
    <View testID="undo-place" pointerEvents="box-none" accessibilityLiveRegion={isWeb ? 'polite' : 'none'} style={[styles.place, { bottom: covered + cover + GAP }]}>
      {isWeb && back && !shown ? <Text style={styles.heard}>{back}</Text> : null}
      {shown ? (
        <View testID="undo-bar" onLayout={(e) => setUndoHeight(e.nativeEvent.layout.height + GAP)} style={[styles.bar, state !== 'failed' && state !== 'refused' && styles.row]}>
          <Text style={styles.text}>{text}</Text>
          {state === 'refused' ? (
            <View style={styles.actions}>
              <Action label="OK" onPress={closeUndo} />
            </View>
          ) : state === 'failed' ? (
            <View style={styles.actions}>
              <Action label="Close" isQuiet onPress={closeUndo} />
              <Action label="Try again" onPress={undo} />
            </View>
          ) : (
            <Action label="Undo" busy={state === 'undoing'} onPress={undo} />
          )}
        </View>
      ) : null}
    </View>
  );
}

function Action({ label, onPress, busy = false, isQuiet = false }: { label: string; onPress: () => void; busy?: boolean; isQuiet?: boolean }) {
  const color = isQuiet ? theme.color.onHero : theme.color.heroButtonFg;
  return (
    <Pressable
      accessibilityRole="button"
      accessibilityLabel={label}
      accessibilityState={{ disabled: busy, busy }}
      disabled={busy}
      onPress={onPress}
      style={[styles.action, !isQuiet && { backgroundColor: theme.color.heroButton }]}
    >
      {busy ? <ActivityIndicator size="small" color={color} /> : null}
      <Text style={[styles.label, { color }]}>{label}</Text>
    </Pressable>
  );
}

const styles = StyleSheet.create({
  place: { position: 'absolute', left: GAP, right: GAP, alignItems: 'center' },
  bar: {
    width: '100%',
    maxWidth: 440,
    backgroundColor: theme.color.hero,
    borderRadius: theme.radius.md,
    paddingVertical: theme.space(2),
    paddingLeft: theme.space(4),
    paddingRight: theme.space(2),
    gap: theme.space(2),
    elevation: 6,
  },
  row: { flexDirection: 'row', alignItems: 'center' },
  text: { flexShrink: 1, flexGrow: 1, color: theme.color.onHero, fontFamily: theme.font.medium, fontSize: 15, paddingVertical: theme.space(1) },
  actions: { flexDirection: 'row', flexWrap: 'wrap', justifyContent: 'flex-end', gap: theme.space(2) },
  action: {
    minHeight: 44,
    minWidth: 44,
    borderRadius: theme.radius.sm,
    paddingHorizontal: theme.space(4),
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'center',
    gap: theme.space(2),
  },
  label: { fontFamily: theme.font.semibold, fontSize: 15 },
  heard: { position: 'absolute', width: 1, height: 1, overflow: 'hidden', opacity: 0 },
});
