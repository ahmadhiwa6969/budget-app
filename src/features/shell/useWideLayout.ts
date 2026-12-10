import { useWindowDimensions } from 'react-native';

/** Window width from which the app uses the wide (desktop web) layout. */
export const WIDE_MIN_WIDTH = 1024;

/** True at ≥1024 px: side navigation, and Plan beside an account register. */
export function useWideLayout(): boolean {
  return useWindowDimensions().width >= WIDE_MIN_WIDTH;
}
