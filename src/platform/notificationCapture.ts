import { requireOptionalNativeModule } from 'expo';
import { Platform } from 'react-native';

export type CaptureAppStats = { pkg: string; installed: boolean; lastAt: number | null; code: number; noAmount: number; other: number };

export type CaptureStatus = {
  /** Why capture can't run here: on the web, a build without the listener, or this phone's Android. */
  unsupported: null | 'web' | 'build' | 'phone';
  /** The stored on/off state. It can be true while `unsupported` is set, so the app can still offer Turn off. */
  enabled: boolean;
  granted: boolean;
  connected: boolean;
  sdk: number;
  /** The default SMS app now. It is never read, also when it was chosen before it became the default. */
  smsApp: string | null;
  /** Android names no default SMS app, although this phone receives SMS. Then no app is read at all. */
  smsAppUnknown: boolean;
  /** The apps that the phone may read. */
  apps: CaptureAppStats[];
};

/** A message that passed the native filter: codes dropped, digits outside the money amounts masked. */
export type QueuedNotification = { seq: number; pkg: string; key: string; when: number; postedAt: number; text: string };

export type LauncherApp = { pkg: string; label: string };

/** The Kotlin module in modules/notification-capture. Android only: absent on web and in Jest. */
type NotificationCaptureModule = {
  getStatus(): Promise<string>;
  enableCapture(packages: string[]): Promise<void>;
  readQueue(): Promise<string>;
  ackQueue(seqs: number[]): Promise<void>;
  listLauncherApps(): Promise<string>;
  openNotificationAccess(): Promise<boolean>;
  clearAll(): Promise<void>;
};

const native = requireOptionalNativeModule<NotificationCaptureModule>('NotificationCapture');

/** The native module is present. It says nothing about the listener: captureStatus() does. */
export const captureAvailable: boolean = native != null;

/** Never logs or rethrows: a JSON error quotes the text it could not read. */
function parse(json: string): unknown {
  try {
    return JSON.parse(json);
  } catch {
    return null;
  }
}

type FieldType = 'string' | 'number' | 'boolean' | 'string|null' | 'number|null';

function hasFields(value: unknown, fields: Record<string, FieldType>): boolean {
  if (typeof value !== 'object' || value === null) return false;
  const v = value as Record<string, unknown>;
  return Object.entries(fields).every(([k, type]) => {
    const [name, orNull] = type.split('|');
    return typeof v[k] === name || (orNull !== undefined && v[k] === null);
  });
}

/** The well-formed entries of a list; anything else is skipped. */
function listOf<T>(value: unknown, fields: Record<keyof T & string, FieldType>): T[] {
  return Array.isArray(value) ? value.filter((e): e is T => hasFields(e, fields)) : [];
}

export async function captureStatus(): Promise<CaptureStatus> {
  const none: CaptureStatus = {
    unsupported: Platform.OS === 'web' ? 'web' : 'build',
    enabled: false,
    granted: false,
    connected: false,
    sdk: 0,
    smsApp: null,
    smsAppUnknown: false,
    apps: [],
  };
  if (!native) return none;
  const status = parse(await native.getStatus());
  const fields = {
    enabled: 'boolean',
    granted: 'boolean',
    connected: 'boolean',
    sdk: 'number',
    smsApp: 'string|null',
    smsAppUnknown: 'boolean',
  } as const;
  if (!hasFields(status, fields)) {
    // Unknown is not off: with enabled the app still offers Turn off, as it does in a build without the listener.
    return { ...none, enabled: true };
  }
  const s = status as CaptureStatus;
  return {
    unsupported: s.unsupported === 'build' || s.unsupported === 'phone' ? s.unsupported : null,
    enabled: s.enabled,
    granted: s.granted,
    connected: s.connected,
    sdk: s.sdk,
    smsApp: s.smsApp,
    smsAppUnknown: s.smsAppUnknown,
    apps: listOf<CaptureAppStats>(s.apps, {
      pkg: 'string',
      installed: 'boolean',
      lastAt: 'number|null',
      code: 'number',
      noAmount: 'number',
      other: 'number',
    }),
  };
}

/** Turns capture on for these apps, or changes the apps while it is on. */
export async function enableCapture(packages: string[]): Promise<void> {
  await native?.enableCapture(packages);
}

/** The waiting messages, oldest first. They stay in the queue until ackCaptureQueue. */
export async function readCaptureQueue(): Promise<QueuedNotification[]> {
  if (!native) return [];
  return listOf<QueuedNotification>(parse(await native.readQueue()), {
    seq: 'number',
    pkg: 'string',
    key: 'string',
    when: 'number',
    postedAt: 'number',
    text: 'string',
  });
}

/** Removes messages the app has stored. */
export async function ackCaptureQueue(seqs: number[]): Promise<void> {
  if (seqs.length > 0) await native?.ackQueue(seqs);
}

/** The phone's launcher apps by label, without Budget and the default SMS app. */
export async function listLauncherApps(): Promise<LauncherApp[]> {
  if (!native) return [];
  return listOf<LauncherApp>(parse(await native.listLauncherApps()), { pkg: 'string', label: 'string' });
}

/** Opens Android's notification access settings; false when no settings page exists. */
export async function openNotificationAccess(): Promise<boolean> {
  return native ? native.openNotificationAccess() : false;
}

/** Turns capture off and deletes the queue, the chosen apps and the counts. Rejects when that failed. */
export async function clearNativeCapture(): Promise<void> {
  await native?.clearAll();
}
