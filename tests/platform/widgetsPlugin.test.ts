// The manifest additions of modules/budget-widgets/plugin: SaveTaskService must stay a shortService
// foreground service with its permission, or startForegroundService from the widget crashes the app
// (MissingForegroundServiceTypeException / no startForeground) on Android 14+.
const plugin = require('../../modules/budget-widgets/plugin/withBudgetWidgets');

function manifest() {
  return { manifest: { $: {}, application: [{ $: { 'android:name': '.MainApplication' } }] } } as any;
}

describe('budget-widgets config plugin', () => {
  test('declares SaveTaskService as a non-exported shortService foreground service', () => {
    const m = plugin.addComponents(manifest());
    const services = m.manifest.application[0].service.map((s: any) => s.$);
    expect(services).toEqual([
      {
        'android:name': 'app.budget.widgets.SaveTaskService',
        'android:exported': 'false',
        'android:foregroundServiceType': 'shortService',
      },
    ]);
  });

  test('asks for the foreground service and wake lock permissions (shortService needs no FOREGROUND_SERVICE_* type permission)', () => {
    expect(plugin.PERMISSIONS).toEqual(
      expect.arrayContaining(['android.permission.FOREGROUND_SERVICE', 'android.permission.WAKE_LOCK']),
    );
    expect(plugin.PERMISSIONS.filter((p: string) => p.startsWith('android.permission.FOREGROUND_SERVICE_'))).toEqual([]);
  });

  test('re-running replaces its entries instead of duplicating them', () => {
    const m = plugin.addComponents(plugin.addComponents(manifest()));
    const names = [...m.manifest.application[0].service, ...m.manifest.application[0].receiver].map((s: any) => s.$['android:name']);
    expect(new Set(names).size).toBe(names.length);
  });

  test('widget dialogs use the day/night dialog style', () => {
    const m = plugin.addComponents(manifest());
    const activities = m.manifest.application[0].activity.map((a: any) => a.$);
    expect(activities).toHaveLength(3);
    for (const a of activities) expect(a['android:theme']).toBe('@style/BudgetWidgetDialog');
  });
});
