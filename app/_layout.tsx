import {
  Inter_400Regular,
  Inter_500Medium,
  Inter_600SemiBold,
  Inter_700Bold,
  useFonts,
} from '@expo-google-fonts/inter';
import { Slot } from 'expo-router';
import * as SplashScreen from 'expo-splash-screen';
import { StatusBar } from 'expo-status-bar';
import { useCallback, useEffect, useState } from 'react';
import { AppState, StyleSheet, Text, View } from 'react-native';

import { getSetting } from '../src/data/sqliteRepository';
import { DataProvider } from '../src/features/data';
import {
  BUDGET_UNREACHABLE,
  SessionProvider,
  useSession,
  useSessionInternals,
  useSessionRedirect,
} from '../src/features/session';
import { useAppLock } from '../src/platform/appLock';
import { Button } from '../src/ui/components';
import { theme } from '../src/ui/theme';

SplashScreen.preventAutoHideAsync();

export default function RootLayout() {
  const [loaded, error] = useFonts({
    Inter_400Regular,
    Inter_500Medium,
    Inter_600SemiBold,
    Inter_700Bold,
  });

  if (!loaded && !error) return null;

  return (
    <View style={{ flex: 1, backgroundColor: theme.color.bg }}>
      <StatusBar style="dark" />
      <SessionProvider>
        <DataProvider>
          <AppShell />
        </DataProvider>
      </SessionProvider>
    </View>
  );
}

function AppShell() {
  const session = useSession();
  useSessionRedirect();

  useEffect(() => {
    if (session.ready) SplashScreen.hideAsync();
  }, [session.ready]);

  if (!session.ready) return null;
  return (
    <>
      <Slot />
      {session.user && session.budgetUnknown ? <BudgetUnreachable retry={session.retryBudget} /> : null}
      <LockGate />
    </>
  );
}

/** The budget lookup failed: retry on demand and whenever the app returns to the foreground. */
function BudgetUnreachable({ retry }: { retry: () => Promise<void> }) {
  const [busy, setBusy] = useState(false);
  useEffect(() => {
    const sub = AppState.addEventListener('change', (s) => {
      if (s === 'active') void retry();
    });
    return () => sub.remove();
  }, [retry]);
  return (
    <View style={[styles.cover, styles.lock]}>
      <Text style={styles.title}>{BUDGET_UNREACHABLE}</Text>
      <Text style={styles.body}>Check your connection and try again.</Text>
      <Button
        label="Retry"
        disabled={busy}
        onPress={() => {
          setBusy(true);
          retry().finally(() => setBusy(false));
        }}
      />
    </View>
  );
}

/** Device build only: covers the app until the user unlocks (never on web, which has no device DB). */
function LockGate() {
  const { native, db } = useSessionInternals();
  const read = useCallback((key: string) => getSetting(db!, key), [db]);
  const lock = useAppLock(native && db ? read : null);
  if (lock.checking) return <View style={styles.cover} />;
  if (!lock.locked) return null;
  return (
    <View style={[styles.cover, styles.lock]}>
      <Text style={styles.title}>Budget is locked</Text>
      <Text style={styles.body}>Unlock with your fingerprint, face or device PIN.</Text>
      <Button label="Unlock" onPress={() => void lock.unlock()} />
    </View>
  );
}

const styles = StyleSheet.create({
  cover: { ...StyleSheet.absoluteFill, backgroundColor: theme.color.bg },
  lock: { alignItems: 'center', justifyContent: 'center', gap: theme.space(3), padding: theme.space(6) },
  title: { fontFamily: theme.font.semibold, fontSize: 20, color: theme.color.ink, textAlign: 'center' },
  body: { fontFamily: theme.font.regular, fontSize: 15, color: theme.color.muted, textAlign: 'center' },
});
