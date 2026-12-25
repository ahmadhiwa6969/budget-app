import Feather from '@expo/vector-icons/Feather';
import React, { useState } from 'react';
import { ActivityIndicator, Image, Modal, Pressable, StyleSheet, Text, View } from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { Button, useSheetsHidden } from '../../ui/components';
import { theme } from '../../ui/theme';
import type { PhotoDraft } from './usePhotos';
import { type ReceiptPhoto, useReceiptActions } from './useReceipts';
import { useShownPicture } from './useShownPicture';
import { PICTURE_WORDS, UPLOAD_WORDS } from './words';

/** One that is with its payment, or one that is only picked. */
export type AnyPhoto = { id: string; draft: PhotoDraft; stored?: undefined } | { id: string; stored: ReceiptPhoto; draft?: undefined };

/** One photo over the whole screen. */
export function PhotoViewer({ photo, title, onClose, onRemove }: { photo: AnyPhoto; title: string; onClose: () => void; onRemove: () => void }) {
  const insets = useSafeAreaInsets();
  const isHidden = useSheetsHidden();
  return (
    <Modal visible={!isHidden} animationType="fade" onRequestClose={onClose}>
      <View testID="photo-viewer" style={[styles.root, { paddingTop: insets.top, paddingBottom: insets.bottom }]}>
        <View style={styles.header}>
          <Pressable accessibilityRole="button" accessibilityLabel="Close photo" style={styles.icon} onPress={onClose}>
            <Feather name="x" size={24} color={theme.color.ink2} />
          </Pressable>
          <Text accessibilityRole="header" style={styles.title}>
            {title}
          </Text>
          <View style={styles.icon} />
        </View>
        {photo.stored ? (
          <Stored photo={photo.stored} title={title} />
        ) : (
          <Image source={{ uri: photo.draft.uri }} accessibilityLabel={title} resizeMode="contain" style={styles.picture} />
        )}
        <View style={styles.bar}>
          {photo.draft?.error ? <Text style={styles.error}>{photo.draft.error}</Text> : null}
          <Button variant="chip" label="Remove" accessibilityLabel="Remove photo" disabled={photo.draft?.isSending} onPress={onRemove} />
        </View>
      </View>
    </Modal>
  );
}

function Stored({ photo, title }: { photo: ReceiptPhoto; title: string }) {
  const { shown, again, onError, onLoad } = useShownPicture(photo.id);
  const { retry } = useReceiptActions();
  const [isTrying, setTrying] = useState(false);
  const isLoading = shown.state === 'loading' || shown.state === 'slow';
  const upload = () => {
    setTrying(true);
    void retry(photo.id)
      .catch(() => {}) // the line below still says what it is
      .finally(() => setTrying(false));
  };
  return (
    <>
      {shown.uri !== null ? (
        <Image source={{ uri: shown.uri }} accessibilityLabel={title} resizeMode="contain" style={styles.picture} onError={onError} onLoad={onLoad} />
      ) : (
        <View style={[styles.picture, styles.instead]}>
          {isLoading ? <ActivityIndicator color={theme.color.accent} /> : null}
          <Text accessibilityLiveRegion="polite" style={styles.text}>
            {PICTURE_WORDS[shown.state]}
          </Text>
          {isLoading ? null : <Button variant="chip" label="Try again" onPress={again} />}
        </View>
      )}
      {photo.upload ? (
        <View style={styles.upload}>
          <Text style={styles.text}>{UPLOAD_WORDS[photo.upload]}</Text>
          {photo.upload === 'phone-only' ? null : <Button variant="chip" label="Upload now" busy={isTrying} onPress={upload} />}
        </View>
      ) : null}
    </>
  );
}

const styles = StyleSheet.create({
  root: { flex: 1, backgroundColor: theme.color.bg },
  header: { flexDirection: 'row', alignItems: 'center', paddingHorizontal: theme.space(2), paddingVertical: theme.space(2) },
  icon: { width: 44, height: 44, alignItems: 'center', justifyContent: 'center' },
  title: { flex: 1, textAlign: 'center', fontFamily: theme.font.semibold, fontSize: 17, color: theme.color.ink },
  picture: { flex: 1, minHeight: 0 },
  instead: { alignItems: 'center', justifyContent: 'center', gap: theme.space(3), padding: theme.space(6) },
  text: { fontFamily: theme.font.regular, fontSize: 14, color: theme.color.muted, textAlign: 'center' },
  upload: { alignItems: 'center', gap: theme.space(2), paddingHorizontal: theme.space(4), paddingTop: theme.space(3) },
  bar: { gap: theme.space(2), padding: theme.space(4) },
  error: { fontFamily: theme.font.regular, fontSize: 13, color: theme.color.overFg, textAlign: 'center' },
});
