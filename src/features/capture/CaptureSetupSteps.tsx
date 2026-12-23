import Feather from '@expo/vector-icons/Feather';
import React, { useCallback, useEffect, useMemo, useState } from 'react';
import { FlatList, Pressable, StyleSheet, Text, TextInput, View } from 'react-native';
import type { CaptureApp } from '../../domain/capture/types';
import type { Account } from '../../domain/types';
import { type LauncherApp, listLauncherApps } from '../../platform/notificationCapture';
import { Button, Chip, KeyboardSpace, useScreenKeyboard } from '../../ui/components';
import { theme } from '../../ui/theme';
import { screen } from '../settings/styles';
import { useAction } from '../shared/useAction';
import { accountsFor, appAccount, CAPTURE_CURRENCIES, hasAccount, withAccount, withUsableAccounts } from './appAccounts';
import { isLikelyPaymentApp } from './useCapture';

const CONSENT = [
  'Android will let Budget see all notifications. Budget ignores every app except the ones you choose here.',
  'Messages that look like login or one-time codes are not kept. Other numbers, such as card numbers, are hidden before a message is saved.',
  'Messages stay on this phone for up to 30 days. They are never synced or exported.',
  'The payment itself (amount, date, shop, account) is saved to your budget and syncs like any other transaction.',
  'Capture can miss payments, so keep checking your balances.',
];

export function ConsentStep({ onNext }: { onNext: () => void }) {
  return (
    <>
      <View style={screen.card}>
        <Text accessibilityRole="header" style={screen.title}>
          Before you turn this on
        </Text>
        {CONSENT.map((line) => (
          <Text key={line} style={screen.text}>
            {line}
          </Text>
        ))}
      </View>
      <Button label="Choose apps" onPress={onNext} />
    </>
  );
}

// ---------- Choose apps ----------

type PickerRow = { kind: 'title'; title: string } | { kind: 'app'; app: LauncherApp; hint: string | null };

const matches = (app: LauncherApp, query: string) => app.label.toLowerCase().includes(query.trim().toLowerCase());

/** Chosen apps that the phone no longer lists come first, so that they can be taken out. */
function pickerRows(launcher: LauncherApp[], before: CaptureApp[], smsApp: string | null, query: string): PickerRow[] {
  const listed = new Set(launcher.map((a) => a.pkg));
  const sections: [string, LauncherApp[]][] = [
    ['CHOSEN BEFORE', before.filter((a) => !listed.has(a.pkg))],
    ['LIKELY PAYMENT APPS', launcher.filter(isLikelyPaymentApp)],
    ['ALL APPS', launcher.filter((a) => !isLikelyPaymentApp(a))],
  ];
  const labels = launcher.map((a) => a.label);
  const isAmbiguous = (label: string) => labels.indexOf(label) !== labels.lastIndexOf(label);
  return sections.flatMap(([title, all]): PickerRow[] => {
    const apps = all.filter((a) => matches(a, query));
    if (apps.length === 0) return [];
    const hint = (a: LauncherApp) => {
      if (listed.has(a.pkg)) return isAmbiguous(a.label) ? a.pkg : null;
      return a.pkg === smsApp ? 'Your messages app now' : 'Not in the app list any more';
    };
    return [{ kind: 'title', title }, ...apps.map((app): PickerRow => ({ kind: 'app', app, hint: hint(app) }))];
  });
}

function AppRow({ app, hint, isChosen, onPress }: { app: LauncherApp; hint: string | null; isChosen: boolean; onPress: () => void }) {
  return (
    <Pressable
      accessibilityRole="checkbox"
      accessibilityLabel={hint === null ? app.label : `${app.label}, ${hint}`}
      accessibilityState={{ checked: isChosen }}
      aria-checked={isChosen}
      onPress={onPress}
      style={styles.app}
    >
      <View style={styles.appText}>
        <Text style={styles.appLabel}>{app.label}</Text>
        {hint === null ? null : <Text style={screen.muted}>{hint}</Text>}
      </View>
      <Feather name={isChosen ? 'check-square' : 'square'} size={22} color={isChosen ? theme.color.accent : theme.color.muted} />
    </Pressable>
  );
}

/** The phone's apps, read only while this is open. */
export function PickerStep({
  before,
  smsApp,
  chosen,
  onChange,
  onNext,
}: {
  /** The apps chosen when the setup began. */
  before: CaptureApp[];
  smsApp: string | null;
  chosen: CaptureApp[];
  onChange: (apps: CaptureApp[]) => void;
  onNext: () => void;
}) {
  const [launcher, setLauncher] = useState<LauncherApp[] | 'failed' | null>(null);
  const [query, setQuery] = useState('');
  const { lift } = useScreenKeyboard();
  const load = useCallback(() => {
    let isAlive = true;
    listLauncherApps().then(
      (apps) => isAlive && setLauncher(apps),
      () => isAlive && setLauncher('failed'),
    );
    return () => {
      isAlive = false;
    };
  }, []);
  useEffect(load, [load]);

  const rows = useMemo(
    () => (Array.isArray(launcher) ? pickerRows(launcher, before, smsApp, query) : []),
    [launcher, before, smsApp, query],
  );
  const chosenPkgs = new Set(chosen.map((a) => a.pkg));
  const toggle = ({ pkg, label }: LauncherApp) => {
    if (chosenPkgs.has(pkg)) return onChange(chosen.filter((a) => a.pkg !== pkg));
    // Taken out and put back in the same visit: it keeps its accounts.
    onChange([...chosen, before.find((a) => a.pkg === pkg) ?? { pkg, label, iqdAccountId: null, usdAccountId: null }]);
  };

  return (
    <KeyboardSpace testID="capture-apps" style={styles.picker}>
      <FlatList
        testID="capture-app-list"
        data={rows}
        extraData={chosen}
        initialNumToRender={20}
        keyExtractor={(r) => (r.kind === 'title' ? `title:${r.title}` : r.app.pkg)}
        keyboardShouldPersistTaps="handled"
        contentContainerStyle={styles.pickerContent}
        ListHeaderComponent={
          <View style={styles.pickerHead}>
            {/* Makes room, so that the apps found show between the field and the keyboard also in large text. */}
            {lift > 0 ? null : (
              <>
                <Text accessibilityRole="header" style={screen.title}>
                  Choose your payment apps
                </Text>
                <Text style={screen.muted}>Your messages app can't be chosen, because it receives codes and private messages.</Text>
              </>
            )}
            <TextInput
              accessibilityLabel="Search apps"
              placeholder="Search apps"
              placeholderTextColor={theme.color.muted}
              value={query}
              onChangeText={setQuery}
              autoCorrect={false}
              returnKeyType="search"
              style={styles.search}
            />
          </View>
        }
        ListEmptyComponent={
          launcher === 'failed' ? (
            <View style={styles.pickerHead}>
              <Text style={screen.error}>The apps on this phone could not be listed.</Text>
              <Button variant="chip" label="Try again" onPress={load} />
            </View>
          ) : launcher ? (
            <Text style={screen.muted}>No apps match.</Text>
          ) : undefined
        }
        renderItem={({ item: r }) =>
          r.kind === 'title' ? (
            <Text accessibilityRole="header" style={styles.section}>
              {r.title}
            </Text>
          ) : (
            <AppRow app={r.app} hint={r.hint} isChosen={chosenPkgs.has(r.app.pkg)} onPress={() => toggle(r.app)} />
          )
        }
      />
      <View style={styles.pickerFoot}>
        <Button label="Continue" disabled={chosen.length === 0} onPress={onNext} />
      </View>
    </KeyboardSpace>
  );
}

// ---------- Accounts ----------

export function AccountsStep({
  chosen,
  accounts,
  isOn,
  onChange,
  onSave,
}: {
  chosen: CaptureApp[];
  accounts: Account[];
  /** Capture is on already: this changes it. */
  isOn: boolean;
  onChange: (apps: CaptureApp[]) => void;
  onSave: (apps: CaptureApp[]) => Promise<void>;
}) {
  const { run, busy, error } = useAction();
  const usable = chosen.map((a) => withUsableAccounts(a, accounts));
  const isComplete = usable.every(hasAccount);
  const hasAny = CAPTURE_CURRENCIES.some((c) => accountsFor(accounts, c).length > 0);
  return (
    <>
      {chosen.map((app) => (
        <View key={app.pkg} style={screen.card}>
          <Text accessibilityRole="header" style={screen.title}>{`Which account does ${app.label} use?`}</Text>
          {CAPTURE_CURRENCIES.map((currency) => {
            const { account, problem } = appAccount(app, currency, accounts);
            const pick = (id: string | null) => onChange(chosen.map((a) => (a.pkg === app.pkg ? withAccount(a, currency, id) : a)));
            const field = `${currency} account`;
            return (
              <View key={currency} style={styles.field}>
                <Text style={screen.muted}>{field}</Text>
                {problem === null ? null : <Text style={screen.error}>{problem}</Text>}
                <View style={screen.row}>
                  {accountsFor(accounts, currency).map((a) => (
                    <Chip
                      key={a.id}
                      label={a.name}
                      accessibilityLabel={`${app.label}, ${field}: ${a.name}`}
                      selected={a.id === account?.id}
                      onPress={() => pick(a.id)}
                    />
                  ))}
                  <Chip
                    label="None"
                    accessibilityLabel={`${app.label}, ${field}: None`}
                    selected={account === null && problem === null}
                    onPress={() => pick(null)}
                  />
                </View>
              </View>
            );
          })}
        </View>
      ))}
      {isComplete ? null : (
        <Text style={screen.muted}>{hasAny ? 'Choose at least one account for each app.' : 'Add an account in IQD or USD first.'}</Text>
      )}
      {error ? (
        <Text accessibilityLiveRegion="polite" style={screen.error}>
          {error}
        </Text>
      ) : null}
      <Button label={isOn ? 'Save' : 'Turn on'} disabled={busy || !isComplete} onPress={() => void run(() => onSave(usable))} />
    </>
  );
}

const styles = StyleSheet.create({
  picker: { flex: 1 },
  pickerContent: { paddingHorizontal: theme.space(4), paddingBottom: theme.space(4) },
  pickerHead: { gap: theme.space(2), paddingTop: theme.space(2) },
  pickerFoot: {
    paddingHorizontal: theme.space(4),
    paddingVertical: theme.space(3),
    borderTopWidth: StyleSheet.hairlineWidth,
    borderTopColor: theme.color.line,
  },
  search: {
    minHeight: 48,
    marginTop: theme.space(1),
    paddingHorizontal: theme.space(3.5),
    borderRadius: theme.radius.sm,
    borderWidth: 1,
    borderColor: theme.color.line,
    backgroundColor: theme.color.surface,
    fontFamily: theme.font.regular,
    fontSize: 15,
    color: theme.color.ink,
  },
  section: {
    fontFamily: theme.font.semibold,
    fontSize: 12,
    letterSpacing: 0.72,
    color: theme.color.muted,
    paddingTop: theme.space(5),
    paddingBottom: theme.space(1.5),
  },
  app: {
    minHeight: 52,
    flexDirection: 'row',
    alignItems: 'center',
    gap: theme.space(3),
    paddingVertical: theme.space(2),
    borderBottomWidth: StyleSheet.hairlineWidth,
    borderBottomColor: theme.color.line,
  },
  appText: { flex: 1 },
  appLabel: { fontFamily: theme.font.medium, fontSize: 15, color: theme.color.ink },
  field: { gap: theme.space(1.5), marginTop: theme.space(1) },
});
