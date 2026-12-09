import { useState } from 'react';
import { ScrollView, StyleSheet, Text, View } from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';

import { useSyncStatus } from '../../src/features/data';
import { UnsyncedChangesError, useSession } from '../../src/features/session';
import { Button, ListRow, Sheet } from '../../src/ui/components';
import { theme } from '../../src/ui/theme';

function syncLine(sync: ReturnType<typeof useSyncStatus>, cloud: boolean): string {
  if (!cloud) return 'Local only — cloud sync isn’t set up';
  if (!sync.enabled) return 'Saved to the cloud'; // web works online against the server
  switch (sync.status) {
    case 'syncing':
      return 'Syncing…';
    case 'offline':
      return 'Offline — changes will sync when you’re back online';
    case 'error':
      return 'Sync problem — will retry';
    default:
      return sync.lastSyncedAt
        ? `Synced at ${new Date(sync.lastSyncedAt).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })}`
        : 'Not synced yet';
  }
}

export default function MoreScreen() {
  const session = useSession();
  const sync = useSyncStatus();
  const insets = useSafeAreaInsets();
  const [confirm, setConfirm] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  async function signOut(force: boolean) {
    setBusy(true);
    setError(null);
    try {
      await session.signOut({ force });
    } catch (e) {
      if (e instanceof UnsyncedChangesError) setConfirm(true);
      else setError(e instanceof Error ? e.message : String(e));
    } finally {
      setBusy(false);
    }
  }

  return (
    <ScrollView style={styles.root} contentContainerStyle={{ paddingTop: insets.top + theme.space(4) }}>
      <Text style={styles.heading}>More</Text>
      <View style={styles.card}>
        <ListRow title="Account" subtitle={session.user?.email ?? 'This device'} />
        <ListRow title="Sync" subtitle={syncLine(sync, session.cloud)} />
      </View>
      {session.cloud ? (
        <View style={styles.actions}>
          <Button variant="chip" label="Sign out" disabled={busy} onPress={() => void signOut(false)} />
          {error ? <Text style={styles.error}>{error}</Text> : null}
        </View>
      ) : null}
      <Sheet visible={confirm} onClose={() => setConfirm(false)}>
        <Text style={styles.sheetText}>You have changes that haven't synced. Sign out and lose them?</Text>
        <View style={styles.sheetButtons}>
          <Button
            variant="dark"
            label="Sign out and lose changes"
            onPress={() => {
              setConfirm(false);
              void signOut(true);
            }}
          />
          <Button variant="ghost" label="Cancel" onPress={() => setConfirm(false)} />
        </View>
      </Sheet>
    </ScrollView>
  );
}

const styles = StyleSheet.create({
  root: { flex: 1, backgroundColor: theme.color.bg },
  heading: {
    fontFamily: theme.font.bold,
    fontSize: 28,
    color: theme.color.ink,
    paddingHorizontal: theme.space(4),
    marginBottom: theme.space(4),
  },
  card: {
    marginHorizontal: theme.space(4),
    borderRadius: theme.radius.md,
    overflow: 'hidden',
    borderWidth: 1,
    borderColor: theme.color.line,
  },
  actions: { margin: theme.space(4), gap: theme.space(2) },
  error: { fontFamily: theme.font.regular, fontSize: 13, color: theme.color.overFg },
  sheetText: { fontFamily: theme.font.medium, fontSize: 16, color: theme.color.ink, marginBottom: theme.space(4) },
  sheetButtons: { gap: theme.space(2) },
});
