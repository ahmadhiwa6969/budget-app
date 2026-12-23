import { useIsFocused } from 'expo-router';
import { BottomTabBarHeightContext } from 'expo-router/js-tabs';
import React, {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  useSyncExternalStore,
} from 'react';
import {
  AppState,
  Keyboard,
  Platform,
  ScrollView,
  type ScrollViewProps,
  TextInput,
  useWindowDimensions,
  View,
  type ViewProps,
} from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';

/** `first` is the height it opened with, which later changes (suggestions, emoji) leave alone. */
type OpenKeyboard = { height: number; first: number };
const CLOSED: OpenKeyboard = { height: 0, first: 0 };

/** A keyboard still open this long after the last sheet closed, or a screen opened, belongs to a field on the screen. */
const SETTLE_MS = 500;

/** The keyboard as the screen in front sees it. */
let screenKeyboard = CLOSED;
let openSheets = 0;
/** Runs from the close of the last sheet, or a change of screen, until SETTLE_MS later. */
let settling: ReturnType<typeof setTimeout> | null = null;
/** Known to be closed although React Native still says it is open. Until its next event. */
let isForgotten = false;
let unsubscribe: (() => void) | null = null;
const subscribers = new Set<() => void>();

// Always 0 on the web, where Keyboard is a stub. A floating keyboard covers nothing, and Android reports it as a
// negative height (0 minus the navigation bar).
const keyboardHeight = () => (Keyboard.isVisible() && !isForgotten ? Math.max(Keyboard.metrics()?.height ?? 0, 0) : 0);

const refresh = () => {
  const height = keyboardHeight();
  // While a sheet is open the keyboard is the sheet's: it can only lower a screen that was already lifted, never lift one.
  const next = openSheets > 0 || settling ? Math.min(height, screenKeyboard.height) : height;
  if (next !== screenKeyboard.height) screenKeyboard = next === 0 ? CLOSED : { height: next, first: screenKeyboard.first || next };
};
const update = () => {
  refresh();
  subscribers.forEach((onChange) => onChange());
};
const stopSettling = () => {
  if (settling) clearTimeout(settling);
  settling = null;
};
const settle = (onEnd?: () => void) => {
  stopSettling();
  settling = setTimeout(() => {
    settling = null;
    onEnd?.();
    update();
  }, SETTLE_MS);
};

const forget = () => {
  if (!unsubscribe || keyboardHeight() === 0) return;
  isForgotten = true;
  update();
};
// The hide event can get lost when Android restarts the app's window. Its fields are new then, so none has the focus.
const forgetUnfocused = () => {
  if (keyboardHeight() > 0 && !TextInput.State.currentlyFocusedInput()) forget();
};

const subscribe = (onChange: () => void) => {
  subscribers.add(onChange);
  if (!unsubscribe) {
    const onEvent = () => {
      isForgotten = false;
      update();
    };
    const subs = [
      Keyboard.addListener('keyboardDidShow', onEvent),
      Keyboard.addListener('keyboardDidHide', onEvent),
      AppState.addEventListener('change', (state) => {
        if (state === 'active') forgetUnfocused();
      }),
    ];
    unsubscribe = () => subs.forEach((s) => s.remove());
    refresh();
  }
  return () => {
    subscribers.delete(onChange);
    if (subscribers.size > 0) return;
    unsubscribe?.();
    unsubscribe = null;
    stopSettling();
    isForgotten = false;
    screenKeyboard = CLOSED;
  };
};
const screenSnapshot = () => {
  if (!unsubscribe) refresh();
  return screenKeyboard;
};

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
  return aboveInset(useSyncExternalStore(subscribe, keyboardHeight, () => 0), bottom);
}

/** Called by Sheet: while one is open, the keyboard is not the screen's. */
export function useOwnsKeyboard(isOpen: boolean) {
  useEffect(() => {
    if (!isOpen) return;
    openSheets += 1;
    stopSettling();
    return () => {
      openSheets -= 1;
      if (openSheets === 0 && unsubscribe) settle();
    };
  }, [isOpen]);
}

/** Closes the keyboard at once for the app, so that the number keypad it replaced is back. */
export const closeKeyboard = () => {
  if (!Keyboard.isVisible()) return;
  Keyboard.dismiss();
  forget();
};

// ---------- Screens ----------

/** Whether this screen is in front. Also true for a component shown without a router, where useIsFocused throws. */
export function useIsInFront(): boolean {
  try {
    return useIsFocused();
  } catch {
    return true;
  }
}

/** With less height than this left (at the normal text size), a form hides what isn't needed while typing. */
const TIGHT = 380;

/**
 * The keyboard over a full screen. `lift`: how much of the screen it covers, above the bottom inset and the tab bar,
 * which the app's layout already keeps free. `isTight`: what was left when it opened is too little for the whole form.
 */
export function useScreenKeyboard(): { lift: number; isTight: boolean } {
  const { top, bottom } = useSafeAreaInsets();
  const { height, fontScale } = useWindowDimensions();
  // Its height includes the inset. 0 in the wide layout, undefined outside the tabs.
  const tabBar = useContext(BottomTabBarHeightContext) ?? 0;
  const isInFront = useIsInFront();
  // A screen that is left keeps its lift until the keyboard has closed, and follows no other screen's keyboard.
  const held = useRef(CLOSED);
  const snapshot = () => (isInFront ? screenSnapshot() : keyboardHeight() > 0 ? held.current : CLOSED);
  const open = useSyncExternalStore(subscribe, snapshot, () => CLOSED);
  useEffect(() => {
    held.current = open;
  }, [open]);
  const covered = aboveInset(open.height, bottom);
  return {
    lift: Math.max(covered - Math.max(tabBar - bottom, 0), 0),
    isTight: covered > 0 && height - top - bottom - aboveInset(open.first, bottom) < TIGHT * fontScale,
  };
}

/** The root of a full screen with a field: everything in it stays above the keyboard. */
export function KeyboardSpace({ style, ...props }: ViewProps) {
  const { lift } = useScreenKeyboard();
  const isInFront = useIsInFront();
  // A keyboard that is open when the screen comes to the front is the last screen's, and usually closing.
  useLayoutEffect(() => {
    if (!isInFront || keyboardHeight() === 0) return;
    screenKeyboard = CLOSED;
    settle(forgetUnfocused);
    update();
  }, [isInFront]);
  return <View {...props} style={[style, lift > 0 && { paddingBottom: lift }]} />;
}

type ViewRef = React.ComponentRef<typeof View>;
/** Longer than Android's own scroll to the focused field, which can come after ours. */
const SCROLL_AGAIN_MS = 350;

type Scroller = {
  reveal: (block: ViewRef, end?: 'top' | 'bottom') => void;
  /** The ref of what the number keypad writes to: in view when the keypad comes back. */
  target: React.RefObject<React.RefObject<ViewRef | null> | null>;
};
const ScrollerCtx = createContext<Scroller | null>(null);

/**
 * The scrolling part of a KeyboardSpace. Android scrolls the focused field itself into what is left of it; a field with
 * something to see below it uses `useReveal`. When the keyboard closes, the form goes back to where it was, unless the
 * user has scrolled it since; either way with the number keypad's target (`useKeypadTarget`) in view.
 */
export function KeyboardScrollView(props: Omit<ScrollViewProps, 'onScroll' | 'onScrollBeginDrag' | 'scrollEventThrottle'>) {
  const isTyping = useScreenKeyboard().lift > 0;
  const scroll = useRef<React.ComponentRef<typeof ScrollView>>(null);
  const offset = useRef(0);
  const before = useRef(0);
  const isMovedByHand = useRef(false);
  const target = useRef<React.RefObject<ViewRef | null>>(null);
  const timer = useRef<ReturnType<typeof setTimeout>>(undefined);

  /** Calls back with the smallest scroll from `from` that shows the block; only this `end` of it if it does not fit. */
  const reach = useCallback((block: ViewRef, done: (from: (y: number) => number) => void, end: 'top' | 'bottom' = 'top') => {
    const content = scroll.current?.getInnerViewRef();
    if (!content) return;
    scroll.current?.getNativeScrollRef()?.measure((_x, _y, _w, room) =>
      block.measureLayout(content, (_left, y, _width, height) =>
        done((from) => (height > room && end === 'bottom' ? y + height - room : y < from || height > room ? y : Math.max(from, y + height - room))),
      ),
    );
  }, []);
  /** Now, and again once Android has laid out the new height and scrolled by itself. */
  const twice = useCallback((move: () => void) => {
    clearTimeout(timer.current);
    move();
    isMovedByHand.current = false;
    timer.current = setTimeout(() => {
      if (!isMovedByHand.current) move();
    }, SCROLL_AGAIN_MS);
  }, []);
  const go = useCallback((y: number, animated: boolean) => {
    if (Math.abs(y - offset.current) >= 1) scroll.current?.scrollTo({ y, animated });
  }, []);

  // Before the effect of a field that reveals itself.
  useLayoutEffect(() => {
    if (!isTyping) return;
    before.current = offset.current;
    isMovedByHand.current = false;
    return () => {
      const chosen = isMovedByHand.current ? offset.current : null;
      twice(() => {
        const back = chosen ?? before.current;
        const writesTo = target.current?.current;
        if (!writesTo) return go(back, false);
        reach(writesTo, (from) => go(from(back) === back ? back : from(before.current), false));
      });
    };
  }, [isTyping, go, reach, twice]);
  useEffect(() => () => clearTimeout(timer.current), []);

  const scroller = useMemo<Scroller>(
    () => ({ target, reveal: (block, end) => twice(() => reach(block, (from) => go(from(offset.current), true), end)) }),
    [go, reach, twice],
  );
  return (
    <ScrollerCtx.Provider value={scroller}>
      <ScrollView
        ref={scroll}
        keyboardShouldPersistTaps="handled"
        {...props}
        scrollEventThrottle={16}
        onScroll={(e) => (offset.current = e.nativeEvent.contentOffset.y)}
        onScrollBeginDrag={() => (isMovedByHand.current = true)}
      />
    </ScrollerCtx.Provider>
  );
}

/**
 * For a field with something below it to see while typing (suggestions, an error): while the field has the keyboard, the
 * whole block is kept in view. `block` goes on the View around both, `field` on the TextInput. `show` brings the block
 * into view once, without a keyboard too: for what a tap has just opened, maybe below the edge. Of a block that does not fit
 * it shows the top, or the `end` asked for.
 */
export function useReveal() {
  const scroller = useContext(ScrollerCtx);
  const ref = useRef<ViewRef>(null);
  const [isFocused, setFocused] = useState(false);
  const isTyping = useScreenKeyboard().lift > 0 && isFocused;
  const reveal = useCallback(() => {
    if (isTyping && ref.current) scroller?.reveal(ref.current);
  }, [isTyping, scroller]);
  useEffect(reveal, [reveal]);
  const field = useMemo(() => ({ onFocus: () => setFocused(true), onBlur: () => setFocused(false) }), []);
  const show = useCallback(
    (end?: 'top' | 'bottom') => {
      if (ref.current) scroller?.reveal(ref.current, end);
    },
    [scroller],
  );
  // onLayout: the suggestions or the error can also come later.
  return { block: { ref, onLayout: reveal }, field, show };
}

/** The ref of what the number keypad writes to, while `isActive`. */
export function useKeypadTarget(isActive: boolean) {
  const target = useContext(ScrollerCtx)?.target;
  const ref = useRef<ViewRef>(null);
  useLayoutEffect(() => {
    if (!isActive || !target) return;
    target.current = ref;
    return () => {
      if (target.current === ref) target.current = null;
    };
  }, [isActive, target]);
  return ref;
}
