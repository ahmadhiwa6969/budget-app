// Config plugin for modules/budget-widgets: registers the headless save service in the Android
// manifest (and the wake lock HeadlessJsTaskService takes). Widget receivers and activities come later.
const { AndroidConfig, withAndroidManifest } = require('expo/config-plugins');

const SAVE_SERVICE = 'app.budget.widgets.SaveTaskService';

/** Adds (or replaces) a <service> entry in the main <application>. */
function upsertService(manifest, service) {
  const app = AndroidConfig.Manifest.getMainApplicationOrThrow(manifest);
  const name = service.$['android:name'];
  app.service = (app.service ?? []).filter((s) => s.$['android:name'] !== name);
  app.service.push(service);
  return manifest;
}

function withBudgetWidgets(config) {
  config = AndroidConfig.Permissions.withPermissions(config, ['android.permission.WAKE_LOCK']);
  return withAndroidManifest(config, (c) => {
    upsertService(c.modResults, { $: { 'android:name': SAVE_SERVICE, 'android:exported': 'false' } });
    return c;
  });
}

module.exports = withBudgetWidgets;
