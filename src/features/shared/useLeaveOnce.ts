import { useCallback, useEffect, useRef } from 'react';
import { useIsInFront } from '../../ui/components';

/**
 * Leaves the screen at most once, and not at all after it has gone: closing during a save leaves at once, and the save,
 * when it is done, must not leave the next screen as well. With another screen on top, going back would close that one:
 * this screen then leaves when it is in front again.
 */
export function useLeaveOnce(leave: () => void) {
  const isInFront = useIsInFront();
  const front = useRef(isInFront);
  const state = useRef<'here' | 'waiting' | 'gone'>('here');
  const go = useCallback(() => {
    if (state.current === 'gone') return;
    state.current = front.current ? 'gone' : 'waiting';
    if (front.current) leave();
  }, [leave]);
  useEffect(() => {
    state.current = 'here';
    return () => {
      state.current = 'gone';
    };
  }, []);
  useEffect(() => {
    front.current = isInFront;
    if (isInFront && state.current === 'waiting') go();
  }, [isInFront, go]);
  return go;
}
