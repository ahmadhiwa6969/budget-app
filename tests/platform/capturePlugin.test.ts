// The manifest additions of modules/notification-capture/plugin. Only a build with BUDGET_CAPTURE=1 runs
// this plugin (app.config.ts); a normal build's manifest must have no notification listener at all.
const plugin = require('../../modules/notification-capture/plugin/withNotificationCapture');

const VIEW_HTTPS = {
  action: [{ $: { 'android:name': 'android.intent.action.VIEW' } }],
  data: [{ $: { 'android:scheme': 'https' } }],
};
const LAUNCHER = {
  action: [{ $: { 'android:name': 'android.intent.action.MAIN' } }],
  category: [{ $: { 'android:name': 'android.intent.category.LAUNCHER' } }],
};
// Whether Budget's own notification access page can be opened, on Android 11+.
const ACCESS_PAGE = { action: [{ $: { 'android:name': 'android.settings.NOTIFICATION_LISTENER_DETAIL_SETTINGS' } }] };

function manifest(queries?: object[]) {
  return {
    manifest: { $: {}, ...(queries ? { queries } : {}), application: [{ $: { 'android:name': '.MainApplication' } }] },
  } as any;
}

describe('notification-capture config plugin', () => {
  test('declares the listener so that only Android can bind it', () => {
    const m = plugin.addComponents(manifest());
    expect(m.manifest.application[0].service).toEqual([
      {
        $: {
          'android:name': 'app.budget.capture.CaptureListenerService',
          'android:exported': 'false',
          'android:label': 'Budget payment capture',
          'android:permission': 'android.permission.BIND_NOTIFICATION_LISTENER_SERVICE',
        },
        'intent-filter': [
          { action: [{ $: { 'android:name': 'android.service.notification.NotificationListenerService' } }] },
        ],
        'meta-data': [
          { $: { 'android:name': 'android.service.notification.disabled_filter_types', 'android:value': 'ongoing' } },
        ],
      },
    ]);
  });

  test('can see launcher apps, and keeps the queries and services already there', () => {
    const before = manifest([{ intent: [VIEW_HTTPS] }]);
    before.manifest.application[0].service = [{ $: { 'android:name': 'app.budget.widgets.SaveTaskService' } }];
    const m = plugin.addComponents(before);
    expect(m.manifest.queries).toEqual([{ intent: [VIEW_HTTPS, LAUNCHER, ACCESS_PAGE] }]);
    expect(m.manifest.application[0].service.map((s: any) => s.$['android:name'])).toEqual([
      'app.budget.widgets.SaveTaskService',
      'app.budget.capture.CaptureListenerService',
    ]);
    expect(plugin.addComponents(manifest()).manifest.queries).toEqual([{ intent: [LAUNCHER, ACCESS_PAGE] }]);
  });

  test('running twice adds nothing', () => {
    const once = plugin.addComponents(manifest([{ intent: [VIEW_HTTPS] }]));
    const copy = JSON.parse(JSON.stringify(once));
    expect(plugin.addComponents(once)).toEqual(copy);
  });

  test('never asks to see every installed app', () => {
    expect(JSON.stringify(plugin.addComponents(manifest()))).not.toContain('QUERY_ALL_PACKAGES');
  });
});
