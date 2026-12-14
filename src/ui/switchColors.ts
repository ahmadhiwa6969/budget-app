import { activeScheme } from './appearance';
import { theme } from './theme';

/**
 * Colours for a `Switch`. In dark every Switch gets the readable thumb and track-off tokens (and the
 * accent track when on). In light each Switch keeps what it set before dark mode: pass the flags for
 * the colours it used (`thumb` = switchThumb, `trackOff` = switchTrackOff, `trackOn` = accent); the rest
 * stay native defaults, so Light is unchanged.
 */
export function switchColors(light: { thumb?: boolean; trackOn?: boolean; trackOff?: boolean } = {}): {
  thumbColor: string | undefined;
  trackColor: { true: string | undefined; false: string | undefined };
} {
  const c = theme.color;
  const dark = activeScheme() === 'dark';
  return {
    thumbColor: dark || light.thumb ? c.switchThumb : undefined,
    trackColor: {
      true: dark || light.trackOn ? c.accent : undefined,
      false: dark || light.trackOff ? c.switchTrackOff : undefined,
    },
  };
}
