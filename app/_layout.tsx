import {
  Inter_400Regular,
  Inter_500Medium,
  Inter_600SemiBold,
  Inter_700Bold,
  useFonts,
} from '@expo-google-fonts/inter';
import { Stack } from 'expo-router';
import * as SplashScreen from 'expo-splash-screen';
import { StatusBar } from 'expo-status-bar';
import React, { useCallback, useEffect, useState } from 'react';
import { AppState, View } from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';

import { getSetting } from '../src/data/sqliteRepository';
import { DataProvider, useBudgetSeeded, useDataReady, useInitialSync } from '../src/features/data';
import { useOnboardingInProgress } from '../src/features/onboarding/progress';
import { ReminderBridge } from '../src/features/schedules/ReminderBridge';
import {
  BUDGET_UNREACHABLE,
  SessionProvider,
  useSession,
  useSessionInternals,
  useSessionRedirect,
} from '../src/features/session';
import { conflictWords } from '../src/features/receipts/words';
import { SessionError } from '../src/features/SessionError';
import { StatusScreen } from '../src/features/StatusScreen';
import { UndoBar } from '../src/features/undo/UndoBar';
import { TestBuildBanner } from '../src/features/shell/TestBuildBanner';
import { useWideLayout } from '../src/features/shell/useWideLayout';
import { useAppLock } from '../src/platform/appLock';
import { activeScheme } from '../src/ui/appearance';
import { SheetsHidden, useBackLeavesApp } from '../src/ui/components';
import { useSystemChrome } from '../src/ui/systemChrome';
import { theme } from '../src/ui/theme';

SplashScreen.preventAutoHideAsync();

export default function RootLayout() {
  const [loaded, error] = useFonts({
    Inter_400Regular,
    Inter_500Medium,
    Inter_600SemiBold,
    Inter_700Bold,
  });

  useSystemChrome();

  if (!loaded && !error) return null;

  return (
    <View style={{ flex: 1, backgroundColor: theme.color.bg }}>
      <StatusBar style={activeScheme() === 'dark' ? 'light' : 'dark'} />
      <TestBuildBanner />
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
  const seeded = useBudgetSeeded();
  const holdOnboarding = useOnboardingInProgress();
  useSessionRedirect({ seeded, holdOnboarding });

  useEffect(() => {
    if (session.ready || session.error) SplashScreen.hideAsync();
  }, [session.ready, session.error]);

  if (!session.ready) return session.error ? <SessionError /> : null; // start-up failed
  return <ReadyShell />;
}

/** The routed app plus whichever full-screen cover applies; covered content is hidden from a11y. */
function ReadyShell() {
  const insets = useSafeAreaInsets();
  const wide = useWideLayout();
  const session = useSession();
  const { native, db } = useSessionInternals();
  const read = useCallback((key: string) => getSetting(db!, key), [db]);
  // Device build only: never on web, which has no device DB.
  const initial = useInitialSync();
  const lock = useAppLock(native && db ? read : null);
  const dataReady = useDataReady();

  let cover: React.ReactNode = null;
  if (lock.checking) cover = <StatusScreen />;
  else if (lock.locked)
    cover = (
      <StatusScreen
        title="Budget is locked"
        body="Unlock with your fingerprint, face or device PIN."
        actions={[{ label: 'Unlock', onPress: () => void lock.unlock() }]}
      />
    );
  else if (session.error) cover = <SessionError />;
  else if (session.accountConflict)
    cover = (
      <StatusScreen
        {...conflictWords(session.accountConflict)}
        actions={[
          { label: 'Erase', variant: 'dark', onPress: () => void session.eraseAndContinue() },
          { label: 'Cancel', variant: 'ghost', onPress: () => void session.cancelAccountSwitch() },
        ]}
      />
    );
  else if (session.user && session.budgetUnknown) cover = <BudgetUnreachable retry={session.retryBudget} />;
  else if (initial.state === 'downloading') cover = <StatusScreen title="Downloading your budget…" />;
  else if (initial.state === 'failed')
    cover = (
      <StatusScreen
        title={BUDGET_UNREACHABLE}
        body="Check your connection and try again."
        actions={[{ label: 'Retry', onPress: initial.retry }]}
      />
    );

  useBackLeavesApp(!!cover, lock.checking);

  return (
    <>
      <View
        // Else a cover would move the whole app into a new view: perhaps the crash seen once behind the app lock (not proven).
        collapsable={false}
        style={{ flex: 1 }}
        importantForAccessibility={cover ? 'no-hide-descendants' : 'auto'}
        accessibilityElementsHidden={!!cover}
      >
        {/* Sheets are native modals drawn above this tree: close them while a cover is up. */}
        <SheetsHidden hidden={!!cover}>
          <Stack
            screenOptions={({ route }) => ({
              headerShown: false,
              // Screens draw their own headers and footers: keep them clear of the phone's status and
              // navigation bars.
              contentStyle: { backgroundColor: theme.color.bg, paddingTop: insets.top, paddingBottom: insets.bottom },
              // Otherwise it follows the screens below. A restore takes those away, and with another presentation this
              // screen would be mounted anew, without what it has to say.
              ...(route.name === 'settings/export' && { presentation: 'card' as const }),
            })}
          >
            {/* The bottom tab bar adds the bottom inset itself; the wide layout's side navigation does not. */}
            <Stack.Screen
              name="(tabs)"
              options={{
                contentStyle: { backgroundColor: theme.color.bg, paddingTop: insets.top, paddingBottom: wide ? insets.bottom : 0 },
              }}
            />
            <Stack.Screen name="add" options={{ presentation: 'modal' }} />
          </Stack>
        </SheetsHidden>
      </View>
      {cover ?? (dataReady ? <UndoBar /> : null)}
      {/* Bill reminders: renders nothing on web, which has no notifications. */}
      {dataReady ? <ReminderBridge /> : null}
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
    <StatusScreen
      title={BUDGET_UNREACHABLE}
      body="Check your connection and try again."
      actions={[
        {
          label: 'Retry',
          disabled: busy,
          onPress: () => {
            setBusy(true);
            retry().finally(() => setBusy(false));
          },
        },
      ]}
    />
  );
}
