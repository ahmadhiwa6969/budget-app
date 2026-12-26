import { AccessibilityInfo, Platform } from 'react-native';

/** With a screen reader it takes longer to get to a button that appeared. */
const WITH_SCREEN_READER_MS = 30_000;

/**
 * How long something the owner may act on stays, when `ms` is enough for most. On the web nobody can tell, and react-native-web says
 * that there is always a screen reader.
 */
export async function timeToAct(ms: number): Promise<number> {
  if (Platform.OS === 'web') return ms;
  // Android's own setting, "Time to take action".
  const asked = Platform.OS === 'android' ? AccessibilityInfo.getRecommendedTimeoutMillis(ms).catch(() => ms) : ms;
  const hasReader = AccessibilityInfo.isScreenReaderEnabled().catch(() => false);
  return Math.max(ms, await asked, (await hasReader) ? WITH_SCREEN_READER_MS : 0);
}
