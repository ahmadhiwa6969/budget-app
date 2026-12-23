import React, { createContext, useContext, useState, useSyncExternalStore } from 'react';
import { Keyboard, Modal, Platform, Pressable, ScrollView, StyleSheet, useWindowDimensions, View } from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { theme } from '../theme';

const HiddenCtx = createContext(false);

/**
 * While `hidden` (the app lock or another full-screen cover is up), every Sheet below is closed.
 * Sheets are RN Modals, which Android draws in their own window above the app, so a cover view in
 * the app tree alone cannot hide them. They come back when `hidden` clears.
 */
export function SheetsHidden({ hidden, children }: { hidden: boolean; children?: React.ReactNode }) {
  return <HiddenCtx.Provider value={hidden}>{children}</HiddenCtx.Provider>;
}

const ContentMaxCtx = createContext<number | undefined>(undefined);

/**
 * The height a lifted sheet has for its content, undefined while the keyboard is closed. A long list caps
 * itself to it, so that the list and the field above it can be on screen together.
 */
export const useSheetContentMax = () => useContext(ContentMaxCtx);

const subscribeKeyboard = (onChange: () => void) => {
  const subs = [Keyboard.addListener('keyboardDidShow', onChange), Keyboard.addListener('keyboardDidHide', onChange)];
  return () => subs.forEach((s) => s.remove());
};
// Always 0 on the web, where Keyboard is a stub. A floating keyboard covers nothing, and Android reports it as a
// negative height (0 minus the navigation bar).
const keyboardHeight = () => (Keyboard.isVisible() ? Math.max(Keyboard.metrics()?.height ?? 0, 0) : 0);

/**
 * How much of an edge-to-edge window the keyboard covers above the app's bottom inset. The keyboard does not resize
 * such a window, so what must stay above it lifts itself. React Native reports the height without the navigation bar
 * on Android but with the home indicator on iOS.
 */
export function useKeyboardLift(): number {
  const { bottom } = useSafeAreaInsets();
  const keyboard = useSyncExternalStore(subscribeKeyboard, keyboardHeight, () => 0);
  return Math.max(Platform.OS === 'ios' ? keyboard - bottom : keyboard, 0);
}

export function Sheet({
  visible,
  onClose,
  children,
}: {
  visible: boolean;
  onClose: () => void;
  children?: React.ReactNode;
}) {
  const hidden = useContext(HiddenCtx);
  // React Native makes a Modal's window edge-to-edge exactly when the app's own window is, so the app's
  // inset is also the part of the sheet the phone's navigation bar covers (0 when it covers nothing).
  const insets = useSafeAreaInsets();
  // React Native reports the keyboard from the app's own window, which gets the same keyboard insets as the Modal's
  // window above it. The sheet's own padding covers the bottom inset.
  const lift = useKeyboardLift();
  const windowHeight = useWindowDimensions().height;
  // The Modal's real height once laid out: older Androids leave the system bars out of the window dimensions.
  const [rootHeight, setRootHeight] = useState<number | null>(null);
  const paddingBottom = theme.space(6) + insets.bottom;
  // Also without a keyboard: a sheet taller than a small screen scrolls instead of losing its top.
  const room = Math.max((rootHeight ?? windowHeight) - lift - insets.top - theme.space(2) - HANDLE_SPACE - paddingBottom, 0);
  const contentMax = lift > 0 ? room : undefined;
  return (
    <Modal transparent animationType="slide" visible={visible && !hidden} onRequestClose={onClose}>
      <View
        testID="sheet-root"
        style={[styles.root, lift > 0 && { paddingBottom: lift }]}
        onLayout={(e) => setRootHeight(e.nativeEvent.layout.height)}
      >
        <Pressable accessibilityLabel="Close sheet" style={styles.scrim} onPress={onClose} />
        <View testID="sheet" style={[styles.sheet, { paddingBottom }]}>
          <View style={styles.handle} />
          {Platform.OS === 'web' ? (
            children
          ) : (
            // Takes its content's height, so it only scrolls when there is less room than that.
            <ScrollView
              testID="sheet-scroll"
              style={{ maxHeight: room }}
              keyboardShouldPersistTaps="handled"
              alwaysBounceVertical={false}
            >
              <ContentMaxCtx.Provider value={contentMax}>{children}</ContentMaxCtx.Provider>
            </ScrollView>
          )}
        </View>
      </View>
    </Modal>
  );
}

const HANDLE = { height: 4, marginTop: theme.space(2.5), marginBottom: theme.space(3) };
const HANDLE_SPACE = HANDLE.height + HANDLE.marginTop + HANDLE.marginBottom;

const styles = StyleSheet.create({
  root: { flex: 1, justifyContent: 'flex-end' },
  scrim: { ...StyleSheet.absoluteFill, backgroundColor: theme.color.scrim },
  sheet: {
    backgroundColor: theme.color.surface,
    borderTopLeftRadius: 28,
    borderTopRightRadius: 28,
    paddingHorizontal: theme.space(4),
  },
  handle: {
    ...HANDLE,
    width: 36,
    borderRadius: 2,
    backgroundColor: theme.color.line,
    alignSelf: 'center',
  },
});
