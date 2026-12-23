// Config plugin for modules/notification-capture: the notification listener service, and queries that let the app
// picker see launcher apps and the module see whether Budget's own notification access page can be opened. app.config.ts lists it only when BUDGET_CAPTURE=1: Play Protect may block an APK
// that has a notification listener, so a normal build must not have one in its manifest.
const { AndroidConfig, withAndroidManifest } = require('expo/config-plugins');

const LISTENER_SERVICE = 'app.budget.capture.CaptureListenerService';
const MAIN = 'android.intent.action.MAIN';
const LAUNCHER = 'android.intent.category.LAUNCHER';
const ACCESS_PAGE = 'android.settings.NOTIFICATION_LISTENER_DETAIL_SETTINGS';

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
  const addQuery = (action, category) => {
    const isThere = queries.some((q) =>
      (q.intent ?? []).some((i) => names(i.action).includes(action) && (!category || names(i.category).includes(category))),
    );
    if (isThere) return;
    if (queries.length === 0) queries.push({});
    (queries[0].intent ??= []).push({ action: [named(action)], ...(category ? { category: [named(category)] } : {}) });
  };
  addQuery(MAIN, LAUNCHER);
  addQuery(ACCESS_PAGE);
  return m;
}

module.exports = function withNotificationCapture(config) {
  return withAndroidManifest(config, (c) => {
    addComponents(c.modResults);
    return c;
  });
};
module.exports.addComponents = addComponents;
