import * as LocalAuthentication from 'expo-local-authentication';
import { useCallback, useEffect, useRef, useState } from 'react';
import { AppState } from 'react-native';

export const LOCK_ENABLED_KEY = 'lock.enabled';
export const LOCK_TIMEOUT_KEY = 'lock.timeoutSec';
const DEFAULT_ENABLED = 'true';
const DEFAULT_TIMEOUT_SEC = 60;

/** Lock when enabled and either a cold start (no background time) or away longer than the timeout. */
export function shouldLock(
  lastBackgroundAt: number | null,
  now: number,
  timeoutSec: number,
  enabled: boolean,
): boolean {
  if (!enabled) return false;
  if (lastBackgroundAt === null) return true;
  return now - lastBackgroundAt > timeoutSec * 1000;
}

export type ReadSetting = (key: string) => Promise<string | null>;

async function lockConfig(read: ReadSetting): Promise<{ enabled: boolean; timeoutSec: number }> {
  const enabled = ((await read(LOCK_ENABLED_KEY)) ?? DEFAULT_ENABLED) === 'true';
  const t = Number((await read(LOCK_TIMEOUT_KEY)) ?? DEFAULT_TIMEOUT_SEC);
  if (!enabled) return { enabled, timeoutSec: DEFAULT_TIMEOUT_SEC };
  // Without any enrolled credential (no PIN/pattern/biometric) there is nothing to unlock with.
  const level = await LocalAuthentication.getEnrolledLevelAsync();
  return {
    enabled: level !== LocalAuthentication.SecurityLevel.NONE,
    timeoutSec: Number.isFinite(t) && t >= 0 ? t : DEFAULT_TIMEOUT_SEC,
  };
}

export type AppLock = { checking: boolean; locked: boolean; unlock(): Promise<void> };

/**
 * App lock for the device build. Pass null (web) to disable. Settings are read through `read`
 * (lock.enabled, default 'true'; lock.timeoutSec, default '60') each time they are evaluated.
 * Locks on cold start and on return from background after the timeout, then prompts once.
 */
export function useAppLock(read: ReadSetting | null): AppLock {
  const readRef = useRef(read);
  readRef.current = read;
  const [state, setState] = useState<'checking' | 'locked' | 'unlocked'>(read ? 'checking' : 'unlocked');
  const alive = useRef(true);
  const prompting = useRef(false);

  const unlock = useCallback(async () => {
    if (prompting.current) return;
    prompting.current = true;
    try {
      const res = await LocalAuthentication.authenticateAsync({
        promptMessage: 'Unlock Budget',
        disableDeviceFallback: false,
      });
      if (res.success && alive.current) setState('unlocked');
    } finally {
      prompting.current = false;
    }
  }, []);

  const evaluate = useCallback(async (lastBackgroundAt: number | null) => {
    const r = readRef.current;
    if (!r) return;
    const { enabled, timeoutSec } = await lockConfig(r);
    if (!alive.current) return;
    if (shouldLock(lastBackgroundAt, Date.now(), timeoutSec, enabled)) setState('locked');
    else setState((s) => (s === 'checking' ? 'unlocked' : s));
  }, []);

  useEffect(() => {
    alive.current = true;
    if (!readRef.current) return;
    evaluate(null).catch(() => alive.current && setState('unlocked'));
    let backgroundAt: number | null = null;
    const sub = AppState.addEventListener('change', (s) => {
      if (s === 'background') backgroundAt = Date.now();
      else if (s === 'active' && backgroundAt !== null) {
        const at = backgroundAt;
        backgroundAt = null;
        evaluate(at).catch(() => undefined);
      }
    });
    return () => {
      alive.current = false;
      sub.remove();
    };
  }, [evaluate]);

  // Prompt as soon as the app locks; the lock view's button retries after a cancel.
  useEffect(() => {
    if (state === 'locked') unlock().catch(() => undefined);
  }, [state, unlock]);

  return { checking: state === 'checking', locked: state === 'locked', unlock };
}
