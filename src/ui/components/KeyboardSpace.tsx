import { BottomTabBarHeightContext } from 'expo-router/js-tabs';
import React, { createContext, useCallback, useContext, useEffect, useMemo, useRef, useState, useSyncExternalStore } from 'react';
import { Keyboard, Platform, ScrollView, type ScrollViewProps, useWindowDimensions, View, type ViewProps } from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';

const subscribeKeyboard = (onChange: () => void) => {
  const subs = [Keyboard.addListener('keyboardDidShow', onChange), Keyboard.addListener('keyboardDidHide', onChange)];
  return () => subs.forEach((s) => s.remove());
};
// Always 0 on the web, where Keyboard is a stub. A floating keyboard covers nothing, and Android reports it as a
// negative height (0 minus the navigation bar).
const keyboardHeight = () => (Keyboard.isVisible() ? Math.max(Keyboard.metrics()?.height ?? 0, 0) : 0);

/**
 * How much of an edge-to-edge window a keyboard of this height covers above the app's bottom inset. The keyboard does
 * not resize such a window, so what must stay above it lifts itself. React Native reports the height without the
 * navigation bar on Android but with the home indicator on iOS.
 */
const aboveInset = (keyboard: number, bottomInset: number) =>
  Math.max(Platform.OS === 'ios' ? keyboard - bottomInset : keyboard, 0);

/** The lift of a sheet, which has a window of its own. Screens use `useScreenKeyboard`. */
export function useKeyboardLift(): number {
  const { bottom } = useSafeAreaInsets();
  return aboveInset(useSyncExternalStore(subscribeKeyboard, keyboardHeight, () => 0), bottom);
}

// ---------- Screens ----------

/** A keyboard still open this long after the last sheet closed belongs to a field on the screen. */
const SETTLE_MS = 500;

// The keyboard as the screens see it. While a sheet is open the keyboard is the sheet's: it can only lower a screen
// that was already lifted, never lift one.
let screenHeight = 0;
let openSheets = 0;
/** Runs from the close of the last sheet until SETTLE_MS later. */
let settling: ReturnType<typeof setTimeout> | null = null;
let unsubscribe: (() => void) | null = null;
const screens = new Set<() => void>();

const limited = () => {
  const height = keyboardHeight();
  return openSheets > 0 || settling ? Math.min(height, screenHeight) : height;
};
const update = () => {
  const next = limited();
  if (next === screenHeight) return;
  screenHeight = next;
  screens.forEach((onChange) => onChange());
};
const stopSettling = () => {
  if (settling) clearTimeout(settling);
  settling = null;
};
const subscribeScreen = (onChange: () => void) => {
  screens.add(onChange);
  if (!unsubscribe) {
    unsubscribe = subscribeKeyboard(update);
    update();
  }
  return () => {
    screens.delete(onChange);
    if (screens.size > 0) return;
    unsubscribe?.();
    unsubscribe = null;
    stopSettling();
    screenHeight = 0;
  };
};
const screenSnapshot = () => (unsubscribe ? screenHeight : limited());

/** Called by Sheet: while one is open, the keyboard is not the screen's. */
export function useOwnsKeyboard(isOpen: boolean) {
  useEffect(() => {
    if (!isOpen) return;
    openSheets += 1;
    stopSettling();
    return () => {
      openSheets -= 1;
      if (openSheets > 0 || !unsubscribe) return;
      settling = setTimeout(() => {
        settling = null;
        update();
      }, SETTLE_MS);
    };
  }, [isOpen]);
}

/** With less height than this left (at the normal text size), a form hides what isn't needed while typing. */
const TIGHT = 380;

/**
 * The keyboard over a full screen. `lift`: how much of the screen it covers, above the bottom inset and the tab bar,
 * which the app's layout already keeps free. `isTight`: what is left is too little for the whole form.
 */
export function useScreenKeyboard(): { lift: number; isTight: boolean } {
  const { top, bottom } = useSafeAreaInsets();
  const { height, fontScale } = useWindowDimensions();
  // Its height includes the inset. 0 in the wide layout, undefined outside the tabs.
  const tabBar = useContext(BottomTabBarHeightContext) ?? 0;
  const covered = aboveInset(useSyncExternalStore(subscribeScreen, screenSnapshot, () => 0), bottom);
  return {
    lift: Math.max(covered - Math.max(tabBar - bottom, 0), 0),
    isTight: covered > 0 && height - top - bottom - covered < TIGHT * fontScale,
  };
}

/** The root of a full screen with a field: everything in it stays above the keyboard. */
export function KeyboardSpace({ style, ...props }: ViewProps) {
  const { lift } = useScreenKeyboard();
  return <View {...props} style={[style, lift > 0 && { paddingBottom: lift }]} />;
}

/** Closes the keyboard, so that the number keypad it replaced is back. */
export const closeKeyboard = () => {
  if (Keyboard.isVisible()) Keyboard.dismiss();
};

type ViewRef = React.ComponentRef<typeof View>;
const RevealCtx = createContext<((block: ViewRef) => void) | null>(null);

/**
 * The scrolling part of a KeyboardSpace. Android scrolls the focused field itself into what is left of it; a field with
 * something to see below it uses `useReveal`.
 */
export function KeyboardScrollView(props: ScrollViewProps) {
  const scroll = useRef<React.ComponentRef<typeof ScrollView>>(null);
  const reveal = useCallback((block: ViewRef) => {
    const content = scroll.current?.getInnerViewRef();
    if (content) block.measureLayout(content, (_x, y) => scroll.current?.scrollTo({ y, animated: true }));
  }, []);
  return (
    <RevealCtx.Provider value={reveal}>
      <ScrollView ref={scroll} keyboardShouldPersistTaps="handled" {...props} />
    </RevealCtx.Provider>
  );
}

/**
 * For a field with something below it to see while typing (suggestions, an error): while the field has the keyboard,
 * the block with both is scrolled to the top. `block` goes on that block, `field` on the TextInput.
 */
export function useReveal() {
  const reveal = useContext(RevealCtx);
  const block = useRef<ViewRef>(null);
  const [isFocused, setFocused] = useState(false);
  const isTyping = useScreenKeyboard().lift > 0 && isFocused;
  useEffect(() => {
    if (isTyping && block.current) reveal?.(block.current);
  }, [isTyping, reveal]);
  const field = useMemo(() => ({ onFocus: () => setFocused(true), onBlur: () => setFocused(false) }), []);
  return { block, field };
}
