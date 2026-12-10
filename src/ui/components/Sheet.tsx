import React, { createContext, useContext } from 'react';
import { Modal, Pressable, StyleSheet, View } from 'react-native';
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
  return (
    <Modal transparent animationType="slide" visible={visible && !hidden} onRequestClose={onClose}>
      <View style={styles.root}>
        <Pressable accessibilityLabel="Close sheet" style={styles.scrim} onPress={onClose} />
        <View style={styles.sheet}>
          <View style={styles.handle} />
          {children}
        </View>
      </View>
    </Modal>
  );
}

const styles = StyleSheet.create({
  root: { flex: 1, justifyContent: 'flex-end' },
  scrim: { ...StyleSheet.absoluteFill, backgroundColor: 'rgba(21,23,26,0.4)' },
  sheet: {
    backgroundColor: theme.color.surface,
    borderTopLeftRadius: 28,
    borderTopRightRadius: 28,
    paddingHorizontal: theme.space(4),
    paddingBottom: theme.space(6),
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
