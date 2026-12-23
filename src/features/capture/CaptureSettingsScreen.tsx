import { useRouter } from 'expo-router';
import React, { useEffect, useRef, useState } from 'react';
import { BackHandler, Linking, ScrollView, Text, View } from 'react-native';
import { captureStore } from '../../data/captureStore';
import { postedDate } from '../../domain/capture/decide';
import type { CaptureApp, CaptureRule } from '../../domain/capture/types';
import type { Account } from '../../domain/types';
import { type CaptureStatus, openNotificationAccess } from '../../platform/notificationCapture';
import { Button, Sheet } from '../../ui/components';
import { ScreenHeader } from '../categories/ScreenHeader';
import { useSessionInternals } from '../session';
import { screen } from '../settings/styles';
import { useAction } from '../shared/useAction';
import { useRows } from '../shared/useRows';
import { dateLabel } from '../transactions/format';
import { turnOffCapture, turnOnCapture } from './actions';
import { appAccount, CAPTURE_CURRENCIES } from './appAccounts';
import { AccountsStep, ConsentStep, PickerStep } from './CaptureSetupSteps';
import { ACTION_LABELS } from './labels';
import { type CaptureSetup, useCaptureSetup } from './useCapture';

const UNSUPPORTED: Record<NonNullable<CaptureStatus['unsupported']>, string> = {
  web: 'Payment capture works in the Android app.',
  build: 'This version of Budget was built without payment capture.',
  phone: "This phone's Android version doesn't support payment capture.",
};

/** What the owner is choosing. Nothing of it is stored or read before the last step's button. */
type Draft = { step: 'consent' | 'apps' | 'accounts'; before: CaptureApp[]; chosen: CaptureApp[] };

/** The phone still has something of a capture that this budget does not have, or no longer has. */
const isLeftOnPhone = ({ status, apps }: CaptureSetup): boolean =>
  status.clearPending || (status.enabled ? apps.length === 0 : status.apps.length > 0);

/** Where capture stands, from what the phone and the budget say now. */
function stateOf(setup: CaptureSetup): 'unsupported' | 'half_off' | 'off' | 'access' | 'on' {
  const { status, hasStored } = setup;
  if (status.unsupported !== null) return 'unsupported';
  // A turn-off or a sign-out that did not finish.
  if (isLeftOnPhone(setup) || (!status.enabled && hasStored)) return 'half_off';
  if (!status.enabled) return 'off';
  return status.granted ? 'on' : 'access';
}

/** More → Payment capture (spec Rulings 1, 6, 9 and 12–16): it shows the next thing to do, or how capture is doing. */
export function CaptureSettingsScreen() {
  const router = useRouter();
  const { db } = useSessionInternals();
  const { setup, refresh } = useCaptureSetup();
  const accounts = useRows<Account>('accounts');
  const [draft, setDraft] = useState<Draft | null>(null);
  const [isTurningOff, setIsTurningOff] = useState(false);

  const before = draft?.before ?? [];
  const isChanging = before.length > 0;
  /** One step back in the draft; false when there is none. */
  const stepBack = (): boolean => {
    if (!draft) return false;
    const isFirst = draft.step === 'consent' || (draft.step === 'apps' && isChanging);
    setDraft(isFirst ? null : { ...draft, step: draft.step === 'accounts' ? 'apps' : 'consent' });
    return true;
  };
  const hardwareBack = useRef(stepBack);
  hardwareBack.current = stepBack;
  useEffect(() => {
    const sub = BackHandler.addEventListener('hardwareBackPress', () => hardwareBack.current());
    return () => sub.remove();
  }, []);

  const save = async (apps: CaptureApp[]) => {
    if (!db) return;
    try {
      await turnOnCapture(db, apps);
    } finally {
      await refresh();
    }
    setDraft(null);
  };
  const turnOff = <Button variant="ghost" label="Turn off" onPress={() => setIsTurningOff(true)} />;

  function view(): React.ReactNode {
    if (setup === null || accounts === null) return null;
    if (setup === 'unknown')
      return (
        <>
          <View style={screen.card}>
            <Text style={screen.text}>Budget could not find out whether payment capture is on.</Text>
          </View>
          <Button label="Try again" onPress={() => void refresh()} />
          {turnOff}
        </>
      );
    const { status, apps, rules, hasStored } = setup;
    const changeApps = (
      <Button
        variant="chip"
        label="Change apps and accounts"
        onPress={() => setDraft({ step: 'apps', before: apps, chosen: apps })}
      />
    );
    switch (stateOf(setup)) {
      case 'unsupported':
        return (
          <>
            <View style={screen.card}>
              <Text style={screen.text}>{UNSUPPORTED[status.unsupported!]}</Text>
            </View>
            {status.enabled || hasStored || isLeftOnPhone(setup) ? turnOff : null}
          </>
        );
      case 'half_off':
        return (
          <>
            <View style={screen.card}>
              <Text accessibilityRole="header" style={screen.title}>
                Payment capture is not turned off completely
              </Text>
              <Text style={screen.text}>
                {isLeftOnPhone(setup)
                  ? 'This phone may still read and keep messages from the apps that were chosen before.'
                  : 'Nothing is read any more, but some of what Budget kept is still on this phone.'}
              </Text>
            </View>
            {turnOff}
          </>
        );
      case 'off':
        return <OffView isStillListed={status.granted} onSetUp={() => setDraft({ step: 'consent', before: [], chosen: [] })} />;
      case 'access':
        return (
          <>
            <AccessView sdk={status.sdk} page={status.accessPage} onOpened={refresh} />
            {changeApps}
            {turnOff}
          </>
        );
      case 'on':
        return (
          <>
            <OnView
              status={status}
              apps={apps}
              rules={rules}
              accounts={accounts}
              changeApps={changeApps}
              onTryAgain={() => save(apps)}
              onForget={async (id) => db && captureStore(db).deleteRule(id)}
            />
            {turnOff}
          </>
        );
    }
  }

  let content: React.ReactNode;
  if (draft?.step === 'apps')
    content = (
      <PickerStep
        before={before}
        smsApp={setup === null || setup === 'unknown' ? null : setup.status.smsApp}
        chosen={draft.chosen}
        onChange={(chosen) => setDraft({ ...draft, chosen })}
        onNext={() => setDraft({ ...draft, step: 'accounts' })}
      />
    );
  else
    content = (
      <ScrollView key={draft?.step ?? 'state'} contentContainerStyle={screen.body}>
        {draft?.step === 'consent' ? (
          <ConsentStep onNext={() => setDraft({ ...draft, step: 'apps' })} />
        ) : draft ? (
          <AccountsStep
            chosen={draft.chosen}
            accounts={accounts ?? []}
            isOn={isChanging}
            onChange={(chosen) => setDraft({ ...draft, chosen })}
            onSave={save}
          />
        ) : (
          view()
        )}
      </ScrollView>
    );

  return (
    <View style={screen.root}>
      <ScreenHeader title="Payment capture" onBack={() => stepBack() || router.back()} />
      {content}
      {isTurningOff ? (
        <TurnOffSheet
          onTurnOff={async () => {
            try {
              await turnOffCapture(db);
            } finally {
              await refresh();
            }
          }}
          onClose={() => setIsTurningOff(false)}
        />
      ) : null}
    </View>
  );
}

const Failure = ({ error }: { error: string | null }) =>
  error ? (
    <Text accessibilityLiveRegion="polite" style={screen.error}>
      {error}
    </Text>
  ) : null;

function OffView({ isStillListed, onSetUp }: { isStillListed: boolean; onSetUp: () => void }) {
  return (
    <>
      <View style={screen.card}>
        <Text accessibilityRole="header" style={screen.title}>
          Add payments automatically
        </Text>
        <Text style={screen.text}>
          Budget can read notifications from the payment apps you choose and add the payments for you to approve.
        </Text>
        <Button label="Set up" onPress={onSetUp} />
      </View>
      {isStillListed ? (
        <View style={screen.card}>
          <Text style={screen.text}>Android still lists Budget under notification access. You can turn that off too.</Text>
          <OpenAccess variant="chip" />
        </View>
      ) : null}
    </>
  );
}

function OpenAccess({ variant, onOpened }: { variant: 'primary' | 'chip'; onOpened?: () => Promise<void> }) {
  const { run, error } = useAction();
  const open = async () => {
    // Its own error is not shown: it is technical, and what to do is the same.
    if ((await openNotificationAccess().catch(() => null)) === null)
      throw new Error('Budget could not open that page. In Android\'s settings, search for "notification access" and find Budget there.');
    // When Android refused Budget's own page, the list opened, and the words must fit it.
    await onOpened?.();
  };
  return (
    <>
      <Button variant={variant} label="Open Android settings" onPress={() => void run(open)} />
      <Failure error={error} />
    </>
  );
}

const OpenAppInfo = () => {
  const { run, error } = useAction();
  const open = () =>
    Linking.openSettings().catch(() => {
      throw new Error("Budget could not open that page. In Android's settings, open Apps, then Budget.");
    });
  return (
    <>
      <Button variant="chip" label="Open app info" onPress={() => void run(open)} />
      <Failure error={error} />
    </>
  );
};

/** From Android 13, access for an app from outside the Play Store must first be allowed on its app-info page. */
const RESTRICTED_SETTINGS_SDK = 33;

function AccessView({ sdk, page, onOpened }: { sdk: number; page: CaptureStatus['accessPage']; onOpened: () => Promise<void> }) {
  return (
    <>
      <View style={screen.card}>
        <Text accessibilityRole="header" style={screen.title}>
          Allow notification access
        </Text>
        <Text style={screen.text}>
          {page === 'own' ? 'Turn on "Allow notification access" for Budget.' : 'Find Budget in the list and turn it on.'}
        </Text>
        <Text style={screen.muted}>Nothing is read until you do.</Text>
        <OpenAccess variant="primary" onOpened={onOpened} />
      </View>
      {sdk >= RESTRICTED_SETTINGS_SDK ? (
        <View style={screen.card}>
          <Text accessibilityRole="header" style={screen.title}>
            If Android says "Restricted setting"
          </Text>
          <Text style={screen.text}>1. Tap OK.</Text>
          <Text style={screen.text}>2. Tap Open app info below.</Text>
          <Text style={screen.text}>3. Tap ⋮ at the top right, then Allow restricted settings.</Text>
          <Text style={screen.text}>4. Come back here and tap Open Android settings again.</Text>
          <Text style={screen.muted}>Android asks this for apps installed outside the Play Store. The wording can differ on your phone.</Text>
          <OpenAppInfo />
        </View>
      ) : null}
    </>
  );
}

/** Why this app is not read although capture is on, or null when it is. */
function whyNotRead({ pkg }: CaptureApp, status: CaptureStatus): 'sms' | 'uninstalled' | 'unknown_to_phone' | null {
  if (pkg === status.smsApp) return 'sms';
  const onPhone = status.apps.find((a) => a.pkg === pkg);
  if (!onPhone) return 'unknown_to_phone';
  return onPhone.installed ? null : 'uninstalled';
}

function OnView({
  status,
  apps,
  rules,
  accounts,
  changeApps,
  onTryAgain,
  onForget,
}: {
  status: CaptureStatus;
  apps: CaptureApp[];
  rules: CaptureRule[];
  accounts: Account[];
  changeApps: React.ReactNode;
  onTryAgain: () => Promise<void>;
  onForget: (ruleId: string) => Promise<unknown>;
}) {
  const isAnyRead = !status.smsAppUnknown && apps.some((a) => whyNotRead(a, status) === null);
  const takenOut = status.apps.map((a) => a.pkg).filter((pkg) => !apps.some((a) => a.pkg === pkg));
  const title = !isAnyRead ? 'Nothing is being read' : status.connected ? 'Capture is on' : 'Waiting for Android';
  return (
    <>
      <View style={screen.card}>
        <Text accessibilityRole="header" accessibilityLiveRegion="polite" style={screen.title}>
          {title}
        </Text>
        {status.smsAppUnknown ? (
          <Text style={screen.text}>
            Android doesn't say which app is your messages app, so Budget reads nothing: it must never read that one. Choose a default SMS app
            in Android's settings, under Apps, Default apps. Then come back here.
          </Text>
        ) : isAnyRead && !status.connected ? (
          <>
            <Text style={screen.text}>
              Nothing is read until Android connects Budget. If this stays, turn notification access for Budget off and on again.
            </Text>
            <OpenAccess variant="chip" />
          </>
        ) : null}
      </View>
      {apps.map((app) => (
        <AppCard key={app.pkg} app={app} status={status} accounts={accounts} onTryAgain={onTryAgain} />
      ))}
      {takenOut.length > 0 ? <TakenOutApps pkgs={takenOut} onTryAgain={onTryAgain} /> : null}
      {changeApps}
      <View style={screen.card}>
        <Text style={screen.text}>
          Not seeing payments? Check that the app shows notifications, and set Budget's battery use to Unrestricted in Android's app settings.
        </Text>
        <OpenAppInfo />
      </View>
      {rules.length > 0 ? <LearnedMessages rules={rules} apps={apps} onForget={onForget} /> : null}
    </>
  );
}

/** A change of apps that the phone did not store: after a restart it has the old list again, without names. */
function TakenOutApps({ pkgs, onTryAgain }: { pkgs: string[]; onTryAgain: () => Promise<void> }) {
  const { run, busy, error } = useAction();
  return (
    <View style={screen.card}>
      {pkgs.map((pkg) => (
        <Text key={pkg} style={screen.error}>{`This phone may still read an app that you took out: ${pkg}`}</Text>
      ))}
      <Button variant="chip" label="Try again" disabled={busy} onPress={() => void run(onTryAgain)} />
      <Failure error={error} />
    </View>
  );
}

function lastRead(ms: number): string {
  const { date, time } = postedDate(ms);
  const day = dateLabel(date);
  return `Last read ${day === 'Today' || day === 'Yesterday' ? day.toLowerCase() : day} ${time}`;
}

function AppCard({
  app,
  status,
  accounts,
  onTryAgain,
}: {
  app: CaptureApp;
  status: CaptureStatus;
  accounts: Account[];
  onTryAgain: () => Promise<void>;
}) {
  const { run, busy, error } = useAction();
  const reason = whyNotRead(app, status);
  const stats = status.apps.find((a) => a.pkg === app.pkg);
  const counts: [number, string][] = stats
    ? [
        [stats.code, 'looked like a code'],
        [stats.noAmount, 'no amount found'],
        [stats.other, 'too long or too many waiting'],
      ]
    : [];
  return (
    <View testID={`capture-app-${app.pkg}`} style={screen.card}>
      <Text accessibilityRole="header" style={screen.title}>
        {app.label}
      </Text>
      {reason === 'sms' ? <Text style={screen.error}>This is your messages app now, so Budget doesn't read it.</Text> : null}
      {reason === 'uninstalled' ? <Text style={screen.error}>This app is not installed any more.</Text> : null}
      {reason === 'unknown_to_phone' ? (
        <>
          <Text style={screen.error}>Budget is not reading this app yet.</Text>
          <Button variant="chip" label="Try again" disabled={busy} onPress={() => void run(onTryAgain)} />
          <Failure error={error} />
        </>
      ) : null}
      {CAPTURE_CURRENCIES.map((currency) => {
        const { account, problem } = appAccount(app, currency, accounts);
        if (problem !== null)
          return (
            <Text key={currency} style={screen.error}>
              {problem}
            </Text>
          );
        return account ? <Text key={currency} style={screen.text}>{`${currency} account: ${account.name}`}</Text> : null;
      })}
      <Text style={screen.muted}>{stats?.lastAt == null ? 'Nothing read yet. Only payments from now on are read.' : lastRead(stats.lastAt)}</Text>
      {counts.map(([n, why]) => (n > 0 ? <Text key={why} style={screen.muted}>{`${n} not kept: ${why}`}</Text> : null))}
    </View>
  );
}

function LearnedMessages({
  rules,
  apps,
  onForget,
}: {
  rules: CaptureRule[];
  apps: CaptureApp[];
  onForget: (ruleId: string) => Promise<unknown>;
}) {
  const { run, busy, error } = useAction();
  return (
    <View style={screen.card}>
      <Text accessibilityRole="header" style={screen.muted}>
        LEARNED MESSAGES
      </Text>
      {rules.map((r) => {
        // An app that was taken out keeps what was learned from it, but not its name.
        const title = `${apps.find((a) => a.pkg === r.pkg)?.label ?? r.pkg} · ${ACTION_LABELS[r.action]}`;
        return (
          <View key={r.id} style={screen.row}>
            <View style={{ flexGrow: 1, flexShrink: 1, flexBasis: 200 }}>
              <Text style={screen.text}>{title}</Text>
              <Text style={screen.muted}>{r.shape}</Text>
            </View>
            <Button
              variant="chip"
              label="Forget"
              accessibilityLabel={`Forget ${title}: ${r.shape}`}
              disabled={busy}
              onPress={() => void run(async () => void (await onForget(r.id)))}
            />
          </View>
        );
      })}
      <Failure error={error} />
    </View>
  );
}

function TurnOffSheet({ onTurnOff, onClose }: { onTurnOff: () => Promise<void>; onClose: () => void }) {
  const { run, busy, error } = useAction();
  return (
    <Sheet visible onClose={onClose}>
      <View style={{ gap: screen.card.gap }}>
        <Text accessibilityRole="header" style={screen.title}>
          Turn off payment capture?
        </Text>
        <Text style={screen.text}>This deletes waiting messages and everything Budget learned. Your transactions stay.</Text>
        <Failure error={error} />
        <Button
          variant="dark"
          label="Turn off and delete"
          disabled={busy}
          onPress={() =>
            void run(async () => {
              await onTurnOff();
              onClose();
            })
          }
        />
        <Button variant="ghost" label="Cancel" onPress={onClose} />
      </View>
    </Sheet>
  );
}
