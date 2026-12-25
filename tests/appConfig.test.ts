import { execFileSync } from 'child_process';
import { existsSync, readdirSync, readFileSync } from 'fs';
import { join } from 'path';
import config from '../app.config';

describe('app config', () => {
  test('M7: Android backup is off (the cloud is the backup; a restored DB would not match SecureStore keys)', () => {
    expect(config.android?.allowBackup).toBe(false);
  });

  test('userInterfaceStyle follows the system', () => {
    expect(config.userInterfaceStyle).toBe('automatic');
  });

  test('dark splash', () => {
    const entry = (config.plugins ?? []).find((p) => Array.isArray(p) && p[0] === 'expo-splash-screen') as
      | [string, { backgroundColor: string; dark: { backgroundColor: string } }]
      | undefined;
    expect(entry?.[1].backgroundColor).toBe('#F6F5F1');
    expect(entry?.[1].dark.backgroundColor).toBe('#111214');
  });

  test('notifications plugin and Android 13 permission', () => {
    expect((config.plugins ?? []).some((p) => (Array.isArray(p) ? p[0] : p) === 'expo-notifications')).toBe(true);
    expect(config.android?.permissions).toContain('android.permission.POST_NOTIFICATIONS');
  });

  test('permissions of the built app: the camera, but no microphone, no access to all photos and no drawing over other apps', () => {
    // The manifest as prebuild would write it, and what the native packages add to it when Gradle merges them.
    const root = join(__dirname, '..');
    const out = execFileSync(join(root, 'node_modules/.bin/expo'), ['config', '--type', 'introspect', '--json'], {
      cwd: root,
      encoding: 'utf8',
      env: { ...process.env, EXPO_OFFLINE: '1' },
    });
    type Entry = { $: Record<string, string> };
    const ours: Entry[] = JSON.parse(out)._internal.modResults.android.manifest.manifest['uses-permission'];
    const removed = new Set(ours.filter((p) => p.$['tools:node'] === 'remove').map((p) => p.$['android:name']));
    const modules = join(root, 'node_modules');
    const manifests = readdirSync(modules)
      .flatMap((n) => (n.startsWith('@') ? readdirSync(join(modules, n)).map((m) => join(n, m)) : [n]))
      .map((n) => join(modules, n, 'android/src/main/AndroidManifest.xml'))
      .filter(existsSync);
    expect(manifests.some((m) => m.includes('expo-image-picker'))).toBe(true);
    const theirs = manifests.flatMap((m) => [...readFileSync(m, 'utf8').matchAll(/<uses-permission[^>]*android:name="([^"]+)"/g)].map((x) => x[1]));
    const merged = new Set([...ours.map((p) => p.$['android:name']), ...theirs].filter((n) => !removed.has(n)));
    expect(merged).toContain('android.permission.CAMERA');
    expect([...merged].filter((n) => /RECORD_AUDIO|READ_MEDIA|READ_EXTERNAL|MANAGE_EXTERNAL|LOCATION|SYSTEM_ALERT_WINDOW/.test(n))).toEqual([]);
  });

  describe('payment capture (C1: Play Protect may block an APK that has a notification listener)', () => {
    const CAPTURE = './modules/notification-capture/plugin/withNotificationCapture';
    const before = process.env.BUDGET_CAPTURE;
    afterEach(() => {
      if (before === undefined) delete process.env.BUDGET_CAPTURE;
      else process.env.BUDGET_CAPTURE = before;
    });

    function pluginsWith(flag: string | undefined): unknown[] {
      if (flag === undefined) delete process.env.BUDGET_CAPTURE;
      else process.env.BUDGET_CAPTURE = flag;
      let plugins: unknown[] = [];
      jest.isolateModules(() => {
        plugins = require('../app.config').default.plugins;
      });
      return plugins;
    }

    test.each([[undefined], [''], ['0'], ['true']])('BUDGET_CAPTURE=%p leaves the listener out', (flag) => {
      const plugins = pluginsWith(flag);
      expect(plugins).toContain('./modules/budget-widgets/plugin/withBudgetWidgets');
      expect(JSON.stringify(plugins)).not.toContain('notification-capture');
    });

    test('BUDGET_CAPTURE=1 adds the listener and changes nothing else', () => {
      const withCapture = pluginsWith('1');
      expect(withCapture).toContain(CAPTURE);
      expect(withCapture.filter((p) => p !== CAPTURE)).toEqual(pluginsWith(undefined));
    });
  });
});
