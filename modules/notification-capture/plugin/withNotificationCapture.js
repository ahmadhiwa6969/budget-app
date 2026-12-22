// Config plugin for modules/notification-capture: the notification listener service, and a query that lets the
// app picker see launcher apps. app.config.ts lists it only when BUDGET_CAPTURE=1: Play Protect may block an APK
// that has a notification listener, so a normal build must not have one in its manifest.
const { AndroidConfig, withAndroidManifest } = require('expo/config-plugins');

const LISTENER_SERVICE = 'app.budget.capture.CaptureListenerService';
const MAIN = 'android.intent.action.MAIN';
const LAUNCHER = 'android.intent.category.LAUNCHER';

const named = (name) => ({ $: { 'android:name': name } });
const names = (entries) => (entries ?? []).map((e) => e.$['android:name']);

/** Adds this module's components to the manifest (exported for tests). */
function addComponents(m) {
  const app = AndroidConfig.Manifest.getMainApplicationOrThrow(m);
  app.service = (app.service ?? []).filter((s) => s.$['android:name'] !== LISTENER_SERVICE);
  app.service.push({
    $: {
      'android:name': LISTENER_SERVICE,
      'android:exported': 'false',
      'android:label': 'Budget payment capture',
      'android:permission': 'android.permission.BIND_NOTIFICATION_LISTENER_SERVICE',
    },
    'intent-filter': [{ action: [named('android.service.notification.NotificationListenerService')] }],
    'meta-data': [
      { $: { 'android:name': 'android.service.notification.disabled_filter_types', 'android:value': 'ongoing' } },
    ],
  });

  const queries = (m.manifest.queries ??= []);
  const seesLaunchers = queries.some((q) =>
    (q.intent ?? []).some((i) => names(i.action).includes(MAIN) && names(i.category).includes(LAUNCHER)),
  );
  if (!seesLaunchers) {
    if (queries.length === 0) queries.push({});
    (queries[0].intent ??= []).push({ action: [named(MAIN)], category: [named(LAUNCHER)] });
  }
  return m;
}

module.exports = function withNotificationCapture(config) {
  return withAndroidManifest(config, (c) => {
    addComponents(c.modResults);
    return c;
  });
};
module.exports.addComponents = addComponents;
