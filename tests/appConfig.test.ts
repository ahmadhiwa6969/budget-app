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
});
