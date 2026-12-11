// Config plugin for modules/budget-widgets: registers in the Android manifest the headless save service
// (and the wake lock HeadlessJsTaskService takes), the quick add widget's receivers and its picker
// activity. The widget's layouts, drawables and provider XML ship in the module's own res/.
const { AndroidConfig, withAndroidManifest } = require('expo/config-plugins');

const PKG = 'app.budget.widgets';
const SAVE_SERVICE = `${PKG}.SaveTaskService`;
const QUICK_ADD_WIDGET = `${PKG}.QuickAddWidget`;
const QUICK_ADD_ACTIONS = `${PKG}.QuickAddActionReceiver`;
const PICKER_ACTIVITY = `${PKG}.PickerActivity`;
const REFRESH_ACTION = `${PKG}.REFRESH`; // WidgetStore.ACTION_REFRESH

/** Adds (or replaces, by android:name) an entry of the given kind in the main <application>. */
function upsert(manifest, kind, entry) {
  const app = AndroidConfig.Manifest.getMainApplicationOrThrow(manifest);
  const name = entry.$['android:name'];
  app[kind] = (app[kind] ?? []).filter((e) => e.$['android:name'] !== name);
  app[kind].push(entry);
  return manifest;
}

function withBudgetWidgets(config) {
  config = AndroidConfig.Permissions.withPermissions(config, ['android.permission.WAKE_LOCK']);
  return withAndroidManifest(config, (c) => {
    const m = c.modResults;
    upsert(m, 'service', { $: { 'android:name': SAVE_SERVICE, 'android:exported': 'false' } });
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
    upsert(m, 'activity', {
      $: {
        'android:name': PICKER_ACTIVITY,
        'android:exported': 'false',
        'android:excludeFromRecents': 'true',
        'android:taskAffinity': '',
        'android:theme': '@android:style/Theme.DeviceDefault.Light.Dialog',
      },
    });
    return c;
  });
}

module.exports = withBudgetWidgets;
