import { useEffect, useRef } from 'react';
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

/**
 * For what covers the app: Back leaves the app, as Android does when no screen wants it, and never reaches the router, which would
 * close the screen behind the cover. The cover stays, and so does that screen.
 */
export function useBackLeavesApp(isCovered: boolean): void {
  useEffect(() => {
    if (!isCovered) return;
    const sub = BackHandler.addEventListener('hardwareBackPress', () => {
      BackHandler.exitApp();
      return true;
    });
    return () => sub.remove();
  }, [isCovered]);
}
