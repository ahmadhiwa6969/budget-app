import config from '../app.config';

describe('app config', () => {
  test('M7: Android backup is off (the cloud is the backup; a restored DB would not match SecureStore keys)', () => {
    expect(config.android?.allowBackup).toBe(false);
  });
});
