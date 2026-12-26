import { useEffect, useLayoutEffect, useRef } from 'react';
import { BackHandler } from 'react-native';
import { useSheetsHidden } from './Sheet';

/**
 * The phone's Back, while `isOn`; `onBack` returns true when nothing else has to happen. The last screen that asked is told first. A
 * screen behind the app lock or another cover isn't told: the owner doesn't see it. Every screen listens through this.
 */
export function useHardwareBack(onBack: () => boolean, isOn = true): void {
  const isHidden = useSheetsHidden();
  const latest = useRef(onBack);
  latest.current = isHidden ? () => false : onBack;
  useEffect(() => {
    if (!isOn) return;
    const sub = BackHandler.addEventListener('hardwareBackPress', () => latest.current());
    return () => sub.remove();
  }, [isOn]);
}

const DECIDING_MS = 2_000;

/**
 * For what covers the app: Back leaves the app, as Android does when no screen wants it, and never reaches the router, which would
 * close the screen behind the cover. The cover stays, and so does that screen. While `isDeciding`, just after the return to the app and
 * for a moment, nobody can know yet whether a cover stays: then Back does nothing, for the owner means the screen they came back to. When
 * that takes longer than DECIDING_MS, Back leaves the app all the same.
 */
export function useBackLeavesApp(isCovered: boolean, isDeciding = false): void {
  const decidingSince = useRef<number | null>(null);
  if (!isDeciding) decidingSince.current = null;
  else decidingSince.current ??= performance.now(); // the phone's clock can be moved
  // Before the cover is drawn, so that no press falls in between.
  useLayoutEffect(() => {
    if (!isCovered) return;
    const sub = BackHandler.addEventListener('hardwareBackPress', () => {
      const since = decidingSince.current;
      if (since === null || performance.now() - since > DECIDING_MS) BackHandler.exitApp();
      return true;
    });
    return () => sub.remove();
  }, [isCovered]);
}
