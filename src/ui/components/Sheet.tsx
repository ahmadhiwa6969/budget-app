import React, { createContext, useContext } from 'react';
import { Modal, Pressable, StyleSheet, View } from 'react-native';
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
  return (
    <Modal transparent animationType="slide" visible={visible && !hidden} onRequestClose={onClose}>
      <View style={styles.root}>
        <Pressable accessibilityLabel="Close sheet" style={styles.scrim} onPress={onClose} />
        <View style={[styles.sheet, { paddingBottom: theme.space(6) + insets.bottom }]}>
          <View style={styles.handle} />
          {children}
        </View>
      </View>
    </Modal>
  );
}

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
    width: 36,
    height: 4,
    borderRadius: 2,
    backgroundColor: theme.color.line,
    alignSelf: 'center',
    marginTop: theme.space(2.5),
    marginBottom: theme.space(3),
  },
});
