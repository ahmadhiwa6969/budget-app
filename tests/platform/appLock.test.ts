import { act, renderHook, waitFor } from '@testing-library/react-native';
import { AppState } from 'react-native';

jest.mock('expo-local-authentication', () => ({
  SecurityLevel: { NONE: 0, SECRET: 1, BIOMETRIC_WEAK: 2, BIOMETRIC_STRONG: 3 },
  getEnrolledLevelAsync: jest.fn(async () => 3),
  authenticateAsync: jest.fn(async () => ({ success: true })),
}));

import * as LocalAuthentication from 'expo-local-authentication';
import { LOCK_ENABLED_KEY, LOCK_TIMEOUT_KEY, shouldLock, useAppLock } from '../../src/platform/appLock';

const auth = LocalAuthentication as jest.Mocked<typeof LocalAuthentication>;

describe('shouldLock', () => {
  const now = 1_000_000;
  test('true when enabled and backgrounded longer than the timeout', () => {
    expect(shouldLock(now - 61_000, now, 60, true)).toBe(true);
  });
  test('false when enabled and back within the timeout', () => {
    expect(shouldLock(now - 60_000, now, 60, true)).toBe(false);
    expect(shouldLock(now - 5_000, now, 60, true)).toBe(false);
  });
  test('false when disabled', () => {
    expect(shouldLock(now - 600_000, now, 60, false)).toBe(false);
    expect(shouldLock(null, now, 60, false)).toBe(false);
  });
  test('true on cold start (lastBackgroundAt null)', () => {
    expect(shouldLock(null, now, 60, true)).toBe(true);
  });
});

describe('useAppLock', () => {
  let appStateCb: ((s: string) => void) | null = null;
  beforeEach(() => {
    jest.clearAllMocks();
    auth.getEnrolledLevelAsync.mockResolvedValue(3 as any);
    auth.authenticateAsync.mockResolvedValue({ success: true } as any);
    jest.spyOn(AppState, 'addEventListener').mockImplementation((_t: any, cb: any) => {
      appStateCb = cb;
      return { remove: () => (appStateCb = null) } as any;
    });
  });

  const reader = (values: Record<string, string> = {}) => async (k: string) => values[k] ?? null;

  test('locks on cold start and unlocks through the device prompt with credential fallback', async () => {
    auth.authenticateAsync.mockResolvedValue({ success: false, error: 'user_cancel' } as any);
    const { result } = await renderHook(() => useAppLock(reader()));
    await waitFor(() => expect(result.current.locked).toBe(true));
    await waitFor(() => expect(auth.authenticateAsync).toHaveBeenCalledTimes(1)); // auto prompt
    expect(auth.authenticateAsync).toHaveBeenCalledWith({
      promptMessage: 'Unlock Budget',
      disableDeviceFallback: false,
    });
    expect(result.current.locked).toBe(true); // cancelled: stays locked
    auth.authenticateAsync.mockResolvedValue({ success: true } as any);
    await act(() => result.current.unlock());
    expect(result.current.locked).toBe(false);
  });

  test('does not lock when the setting is off', async () => {
    const { result } = await renderHook(() => useAppLock(reader({ [LOCK_ENABLED_KEY]: 'false' })));
    await waitFor(() => expect(result.current.checking).toBe(false));
    expect(result.current.locked).toBe(false);
    expect(auth.authenticateAsync).not.toHaveBeenCalled();
  });

  test('does not lock when the device has no credential enrolled', async () => {
    auth.getEnrolledLevelAsync.mockResolvedValue(0 as any);
    const { result } = await renderHook(() => useAppLock(reader()));
    await waitFor(() => expect(result.current.checking).toBe(false));
    expect(result.current.locked).toBe(false);
    expect(auth.authenticateAsync).not.toHaveBeenCalled();
  });

  test('never locks without a settings reader (web)', async () => {
    const { result } = await renderHook(() => useAppLock(null));
    expect(result.current.locked).toBe(false);
    expect(result.current.checking).toBe(false);
  });

  test('locks on return from background only after the timeout', async () => {
    const now = jest.spyOn(Date, 'now');
    now.mockReturnValue(1_000_000);
    const { result } = await renderHook(() => useAppLock(reader({ [LOCK_TIMEOUT_KEY]: '30' })));
    await waitFor(() => expect(result.current.locked).toBe(false)); // auto-unlocked at cold start
    await waitFor(() => expect(appStateCb).not.toBeNull());

    await act(async () => appStateCb!('background'));
    now.mockReturnValue(1_020_000); // 20 s
    auth.authenticateAsync.mockResolvedValue({ success: false } as any);
    await act(async () => appStateCb!('active'));
    expect(result.current.locked).toBe(false);

    await act(async () => appStateCb!('background'));
    now.mockReturnValue(1_051_000); // 31 s
    await act(async () => appStateCb!('active'));
    await waitFor(() => expect(result.current.locked).toBe(true));
    now.mockRestore();
  });

  test('covers the app synchronously on return from background, before the settings resolve', async () => {
    const now = jest.spyOn(Date, 'now');
    now.mockReturnValue(1_000_000);
    let gate: Promise<void> | null = null;
    let open = () => {};
    const read = async (k: string) => {
      if (gate) await gate;
      return k === LOCK_TIMEOUT_KEY ? '30' : null;
    };
    const { result } = await renderHook(() => useAppLock(read));
    await waitFor(() => expect(result.current.locked).toBe(false)); // auto-unlocked at cold start
    await waitFor(() => expect(appStateCb).not.toBeNull());

    await act(async () => appStateCb!('background'));
    gate = new Promise<void>((r) => (open = r)); // settings reads now hang
    now.mockReturnValue(1_031_000);
    auth.authenticateAsync.mockResolvedValue({ success: false } as any);
    await act(async () => appStateCb!('active'));
    expect(result.current.checking || result.current.locked).toBe(true); // never 'unlocked'
    expect(result.current.locked).toBe(false);
    await act(async () => open());
    await waitFor(() => expect(result.current.locked).toBe(true));
    now.mockRestore();
  });

  test('fails closed when the settings cannot be read', async () => {
    auth.authenticateAsync.mockResolvedValue({ success: false } as any);
    const { result } = await renderHook(() =>
      useAppLock(async () => {
        throw new Error('db closed');
      }),
    );
    await waitFor(() => expect(result.current.locked).toBe(true));
  });

  test('fails closed when enrolment cannot be read while the lock is enabled', async () => {
    auth.getEnrolledLevelAsync.mockRejectedValue(new Error('native error'));
    auth.authenticateAsync.mockResolvedValue({ success: false } as any);
    const { result } = await renderHook(() => useAppLock(reader()));
    await waitFor(() => expect(result.current.locked).toBe(true));
  });

  test('stays open when the lock is disabled even if enrolment cannot be read', async () => {
    auth.getEnrolledLevelAsync.mockRejectedValue(new Error('native error'));
    const { result } = await renderHook(() => useAppLock(reader({ [LOCK_ENABLED_KEY]: 'false' })));
    await waitFor(() => expect(result.current.checking).toBe(false));
    expect(result.current.locked).toBe(false);
  });
});
