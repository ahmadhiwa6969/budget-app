import { useEffect, useState } from 'react';
import { useReceiptPicture } from './useReceipts';

export type ShownPicture = { state: 'loading' | 'slow' | 'missing' | 'unreachable' | 'broken'; uri: null } | { state: 'ready'; uri: string };

/** It then says why it takes so long: one request about photos runs at a time, and an upload can be before it. */
const SLOW_MS = 4000;

/**
 * A stored photo for an <Image>, whose `onError` and `onLoad` belong here: the address of a picture can stop working while it is
 * shown (on the web only the last ones are kept), so the first failure looks for it anew, and only the second says that it is broken.
 */
export function useShownPicture(id: string): { shown: ShownPicture; again(): void; onError(): void; onLoad(): void } {
  const { picture, retry } = useReceiptPicture(id);
  const [failures, setFailures] = useState(0);
  const [isSlow, setSlow] = useState(false);
  const isLoading = picture === null;
  useEffect(() => {
    if (!isLoading) return;
    const timer = setTimeout(() => setSlow(true), SLOW_MS);
    return () => {
      clearTimeout(timer);
      setSlow(false);
    };
  }, [isLoading]);

  let shown: ShownPicture;
  if (failures > 1) shown = { state: 'broken', uri: null };
  else if (!picture) shown = { state: isSlow ? 'slow' : 'loading', uri: null };
  else shown = picture.state === 'ready' ? picture : { state: picture.state, uri: null };
  return {
    shown,
    again: () => {
      setFailures(0);
      retry();
    },
    onError: () => {
      setFailures(failures + 1);
      if (failures === 0) retry();
    },
    onLoad: () => setFailures(0),
  };
}
