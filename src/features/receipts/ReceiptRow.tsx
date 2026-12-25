import Feather from '@expo/vector-icons/Feather';
import React, { useEffect, useRef, useState } from 'react';
import { ActivityIndicator, Image, Linking, Platform, Pressable, StyleSheet, Text, View } from 'react-native';
import { RECEIPT_LIMIT } from '../../domain/receipts';
import type { PhotoSource } from '../../platform/pickPhoto';
import { Button, closeKeyboard, Sheet, useReveal } from '../../ui/components';
import { theme } from '../../ui/theme';
import { useSession } from '../session';
import { useAction } from '../shared/useAction';
import { Card, formStyles, FormRow } from '../transactions/parts';
import { type AnyPhoto, PhotoViewer } from './PhotoViewer';
import type { PhotoDraft, Photos } from './usePhotos';
import { type ReceiptPhoto, useReceipts } from './useReceipts';
import { useShownPicture } from './useShownPicture';
import { uploadLine } from './words';

type Props = {
  photos: Photos;
  /** Of a payment that is saved. Null: they are added once it is. */
  transactionId: string | null;
  /** Why photos can't be kept with this payment. The row is then there only for those that are picked already. */
  notKept?: string | null;
  /** Another button tries again. */
  isRetryElsewhere?: boolean;
};

/** `Receipt` on the Expense and Income form: one row until there is a photo. Reads nothing for a payment that isn't saved. */
export function ReceiptRow(p: Props) {
  if (p.notKept && !p.photos.drafts.length) return null;
  return <Card>{p.transactionId ? <SavedRow {...p} transactionId={p.transactionId} /> : <Row {...p} stored={[]} />}</Card>;
}
const SavedRow = (p: Props & { transactionId: string }) => <Row {...p} stored={useReceipts(p.transactionId) ?? []} />;

function Row({ photos, transactionId, notKept, isRetryElsewhere, stored }: Props & { stored: ReceiptPhoto[] }) {
  const { cloud } = useSession();
  const [isAsking, setAsking] = useState(false);
  const [viewing, setViewing] = useState<string | null>(null);
  const { drafts } = photos;
  const all: AnyPhoto[] = [
    ...stored.map((s) => ({ id: s.id, stored: s })),
    ...drafts.filter((d) => !stored.some((s) => s.id === d.id)).map((d) => ({ id: d.id, draft: d })),
  ];
  const canAdd = !notKept && all.length + (photos.isPreparing ? 1 : 0) < RECEIPT_LIMIT;
  const start = () => {
    closeKeyboard();
    if (Platform.OS === 'web') void photos.pick('library', transactionId);
    else setAsking(true);
  };
  const failed = drafts.find((d) => d.error !== null);
  const isOnlyHere = Platform.OS !== 'web' && !cloud && all.length > 0;
  const line = isOnlyHere ? uploadLine(['phone-only']) : uploadLine(stored.map((s) => s.upload));
  const titleOf = (i: number) => (all.length > 1 ? `Photo ${i + 1} of ${all.length}` : 'Photo');
  const at = all.findIndex((p) => p.id === viewing);

  // It is near the end of the form: what an action here has changed can be below the edge.
  const { block, show } = useReveal();
  const news = [photos.isPreparing && 'preparing', drafts.length, photos.error, failed?.error, photos.canUndo && 'undo'].filter(Boolean).join('|');
  const seen = useRef(news);
  useEffect(() => {
    if (news && news !== seen.current) show('bottom');
    seen.current = news;
  }, [news, show]);

  return (
    <View testID="receipt" {...block}>
      {all.length === 0 ? (
        photos.isPreparing ? (
          <FormRow label="Receipt" value="Adding the photo…" isAlone />
        ) : (
          <FormRow label="Receipt" value="Add a photo" onPress={start} isAlone />
        )
      ) : (
        <View style={styles.photos}>
          <Text style={styles.label}>Receipt</Text>
          <View style={styles.tiles}>
            {all.map((p, i) => {
              const open = () => {
                closeKeyboard();
                setViewing(p.id);
              };
              return p.stored ? (
                <StoredTile key={p.id} photo={p.stored} title={titleOf(i)} onPress={open} />
              ) : (
                <DraftTile key={p.id} draft={p.draft} title={titleOf(i)} onPress={open} />
              );
            })}
            {photos.isPreparing ? (
              <View accessibilityLabel="Adding the photo…" style={[styles.tile, styles.center]}>
                <ActivityIndicator color={theme.color.accent} />
              </View>
            ) : canAdd ? (
              <Pressable accessibilityRole="button" accessibilityLabel="Add another photo" style={[styles.tile, styles.center]} onPress={start}>
                <Feather name="plus" size={22} color={theme.color.ink2} />
              </Pressable>
            ) : null}
          </View>
        </View>
      )}
      <Messages>
        {notKept ? <Text style={formStyles.caption}>{notKept}</Text> : null}
        {line ? <Text style={formStyles.caption}>{line}</Text> : null}
        {photos.error ? <Text style={styles.error}>{photos.error}</Text> : null}
        {failed ? <Text style={styles.error}>{failed.error}</Text> : null}
        {failed && transactionId && !isRetryElsewhere ? (
          <Button variant="chip" label="Try again" accessibilityLabel="Try adding the photo again" onPress={() => void photos.send(transactionId)} />
        ) : null}
        {photos.canUndo ? (
          <View style={styles.undo}>
            <Text style={[formStyles.caption, styles.grow]}>Photo removed</Text>
            <Button variant="ghost" label="Undo" accessibilityLabel="Undo removing the photo" onPress={() => void photos.undo()} />
          </View>
        ) : null}
      </Messages>
      {isAsking ? <SourceSheet pick={(source, onOpen) => photos.pick(source, transactionId, onOpen)} onClose={() => setAsking(false)} /> : null}
      {at >= 0 ? (
        <PhotoViewer
          key={viewing}
          photo={all[at]}
          title={titleOf(at)}
          onClose={() => setViewing(null)}
          onRemove={() => {
            setViewing(null);
            void photos.remove(all[at].id);
          }}
        />
      ) : null}
    </View>
  );
}

const Messages = ({ children }: { children: React.ReactNode[] }) =>
  children.some(Boolean) ? <View style={styles.messages}>{children}</View> : null;

function DraftTile({ draft, title, onPress }: { draft: PhotoDraft; title: string; onPress: () => void }) {
  const state = draft.isSending ? ', being added' : draft.error ? ', not added' : '';
  return (
    <Pressable accessibilityRole="button" accessibilityLabel={title + state} style={[styles.tile, draft.error ? styles.failed : null]} onPress={onPress}>
      <Image source={{ uri: draft.uri }} resizeMethod="resize" style={[styles.small, draft.isSending && styles.faint]} />
      {draft.isSending ? <ActivityIndicator style={styles.over} color={theme.color.accent} /> : null}
    </Pressable>
  );
}

const ICONS = { missing: 'image', unreachable: 'wifi-off', broken: 'alert-circle' } as const;
const TILE_STATES = { loading: ', loading', slow: ', loading', missing: ', not available', unreachable: ', not loaded', broken: ", can't be shown", ready: '' };

function StoredTile({ photo, title, onPress }: { photo: ReceiptPhoto; title: string; onPress: () => void }) {
  const { shown, onError, onLoad } = useShownPicture(photo.id);
  return (
    <Pressable accessibilityRole="button" accessibilityLabel={title + TILE_STATES[shown.state]} style={[styles.tile, styles.center]} onPress={onPress}>
      {shown.state === 'ready' ? (
        <Image source={{ uri: shown.uri }} resizeMethod="resize" style={styles.small} onError={onError} onLoad={onLoad} />
      ) : shown.state === 'loading' || shown.state === 'slow' ? (
        <ActivityIndicator color={theme.color.accent} />
      ) : (
        <Feather name={ICONS[shown.state]} size={22} color={theme.color.muted} />
      )}
    </Pressable>
  );
}

/** On the phone: where the photo comes from. What it says about the camera stays until it is closed. */
function SourceSheet({
  pick,
  onClose,
}: {
  pick: (source: PhotoSource, onOpen: () => void) => Promise<{ canAskAgain: boolean } | null>;
  onClose: () => void;
}) {
  const [refusal, setRefusal] = useState<{ canAskAgain: boolean } | null>(null);
  const { run, error } = useAction();
  const from = (source: PhotoSource) => {
    setRefusal(null);
    void pick(source, onClose).then(setRefusal);
  };
  const openSettings = () =>
    run(() =>
      Linking.openSettings().catch(() => {
        throw new Error("Budget could not open that page. In Android's settings, open Apps, then Budget.");
      }),
    );
  return (
    <Sheet visible onClose={onClose}>
      <View style={styles.sheet}>
        <Text style={styles.title}>Receipt</Text>
        {refusal ? (
          <>
            <Text accessibilityLiveRegion="polite" style={styles.text}>
              {refusal.canAskAgain
                ? 'Budget needs the camera to take a photo. Tap Take a photo to be asked again. You can still choose a photo without it.'
                : "Budget isn't allowed to use the camera. In the settings, open Permissions, then Camera, and allow it. You can still choose a photo without it."}
            </Text>
            <Button variant="chip" label="Open settings" onPress={() => void openSettings()} />
            {error ? <Text style={styles.error}>{error}</Text> : null}
          </>
        ) : null}
        <Button variant="dark" label="Take a photo" onPress={() => from('camera')} />
        <Button variant="dark" label="Choose a photo" onPress={() => from('library')} />
      </View>
    </Sheet>
  );
}

const TILE = 64;
const styles = StyleSheet.create({
  photos: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: theme.space(3),
    paddingHorizontal: theme.space(3.5),
    paddingVertical: theme.space(2.5),
  },
  label: { fontFamily: theme.font.regular, fontSize: 14, color: theme.color.muted },
  tiles: { flex: 1, flexDirection: 'row', flexWrap: 'wrap', justifyContent: 'flex-end', gap: theme.space(2) },
  tile: {
    width: TILE,
    height: TILE,
    borderRadius: 10,
    borderWidth: 1,
    borderColor: theme.color.line,
    backgroundColor: theme.color.chip,
    overflow: 'hidden',
  },
  center: { alignItems: 'center', justifyContent: 'center' },
  small: { width: '100%', height: '100%' },
  faint: { opacity: 0.4 },
  over: { ...StyleSheet.absoluteFill },
  failed: { borderColor: theme.color.overFg },
  messages: { gap: theme.space(2), paddingHorizontal: theme.space(3.5), paddingBottom: theme.space(2.5) },
  undo: { flexDirection: 'row', alignItems: 'center' },
  grow: { flex: 1 },
  error: { fontFamily: theme.font.regular, fontSize: 13, color: theme.color.overFg },
  sheet: { gap: theme.space(3) },
  title: { fontFamily: theme.font.semibold, fontSize: 18, color: theme.color.ink },
  text: { fontFamily: theme.font.regular, fontSize: 14, color: theme.color.muted },
});
