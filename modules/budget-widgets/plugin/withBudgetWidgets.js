// Config plugin for modules/budget-widgets: registers in the Android manifest the headless save service
// (a foreground service of type shortService, so a widget tap may start it; plus the wake lock
// HeadlessJsTaskService takes and the foreground service permission), the quick add and balance widgets' receivers, the quick add picker,
// the balance configuration activity and the balance switcher. The widget's layouts, drawables and provider XML ship in the module's own res/.
const { AndroidConfig, withAndroidManifest } = require('expo/config-plugins');

const PKG = 'app.budget.widgets';
const SAVE_SERVICE = `${PKG}.SaveTaskService`;
const QUICK_ADD_WIDGET = `${PKG}.QuickAddWidget`;
const QUICK_ADD_ACTIONS = `${PKG}.QuickAddActionReceiver`;
const BALANCE_WIDGET = `${PKG}.BalanceWidget`;
const BALANCE_CONFIG = `${PKG}.BalanceConfigActivity`;
const PICKER_ACTIVITY = `${PKG}.PickerActivity`;
const BALANCE_SWITCH = `${PKG}.BalanceSwitchActivity`;
const REFRESH_ACTION = `${PKG}.REFRESH`; // WidgetStore.ACTION_REFRESH
const PERMISSIONS = ['android.permission.WAKE_LOCK', 'android.permission.FOREGROUND_SERVICE'];

/** Adds (or replaces, by android:name) an entry of the given kind in the main <application>. */
function upsert(manifest, kind, entry) {
  const app = AndroidConfig.Manifest.getMainApplicationOrThrow(manifest);
  const name = entry.$['android:name'];
  app[kind] = (app[kind] ?? []).filter((e) => e.$['android:name'] !== name);
  app[kind].push(entry);
  return manifest;
}

/** Adds this module's components to the manifest (exported for tests). */
function addComponents(m) {
  // SaveTaskService starts with startForegroundService from the widget's Save tap (a plain background
  // start is refused once the app has been in the background ~1 min). Android 14+ needs the type;
  // shortService needs no permission beyond FOREGROUND_SERVICE and runs at most ~3 min.
  upsert(m, 'service', {
    $: { 'android:name': SAVE_SERVICE, 'android:exported': 'false', 'android:foregroundServiceType': 'shortService' },
  });
  // The provider is exported so the launcher can bind it; taps go to the non-exported action receiver.
  upsert(m, 'receiver', {
    $: { 'android:name': QUICK_ADD_WIDGET, 'android:exported': 'true', 'android:label': '@string/budget_widget_quick_add_label' },
    'intent-filter': [
      {
        action: [
          { $: { 'android:name': 'android.appwidget.action.APPWIDGET_UPDATE' } },
          { $: { 'android:name': REFRESH_ACTION } },
        ],
      },
    ],
    'meta-data': [{ $: { 'android:name': 'android.appwidget.provider', 'android:resource': '@xml/quick_add_widget_info' } }],
  });
  upsert(m, 'receiver', { $: { 'android:name': QUICK_ADD_ACTIONS, 'android:exported': 'false' } });
  upsert(m, 'receiver', {
    $: { 'android:name': BALANCE_WIDGET, 'android:exported': 'true', 'android:label': '@string/budget_widget_balance_label' },
    'intent-filter': [
      {
        action: [
          { $: { 'android:name': 'android.appwidget.action.APPWIDGET_UPDATE' } },
          { $: { 'android:name': REFRESH_ACTION } },
        ],
      },
    ],
    'meta-data': [{ $: { 'android:name': 'android.appwidget.provider', 'android:resource': '@xml/balance_widget_info' } }],
  });
  // The launcher starts the configuration activity when a balance widget is placed.
  upsert(m, 'activity', {
    $: { 'android:name': BALANCE_CONFIG, 'android:exported': 'true', 'android:theme': '@android:style/Theme.DeviceDefault.Light.Dialog' },
    'intent-filter': [{ action: [{ $: { 'android:name': 'android.appwidget.action.APPWIDGET_CONFIGURE' } }] }],
  });
  upsert(m, 'activity', {
    $: {
      'android:name': PICKER_ACTIVITY,
      'android:exported': 'false',
      'android:excludeFromRecents': 'true',
      'android:taskAffinity': '',
      'android:theme': '@android:style/Theme.DeviceDefault.Light.Dialog',
    },
  });
  // The balance widget's ▾ switcher (a dialog like the picker; never the app's task).
  upsert(m, 'activity', {
    $: {
      'android:name': BALANCE_SWITCH,
      'android:exported': 'false',
      'android:excludeFromRecents': 'true',
      'android:taskAffinity': '',
      'android:theme': '@android:style/Theme.DeviceDefault.Light.Dialog',
    },
  });
  return m;
}

function withBudgetWidgets(config) {
  config = AndroidConfig.Permissions.withPermissions(config, PERMISSIONS);
  return withAndroidManifest(config, (c) => {
    addComponents(c.modResults);
    return c;
  });
}

module.exports = withBudgetWidgets;
module.exports.SAVE_SERVICE = SAVE_SERVICE;
module.exports.PERMISSIONS = PERMISSIONS;
module.exports.addComponents = addComponents;
