/** How long a run may keep the app from drawing and hearing touches. */
const SLICE_MS = 30;

export type Pause = () => Promise<void>;

/** A pause that lets the app go on, once a slice is used up. Until then it returns at once. */
export function pacer(): Pause {
  let since = Date.now();
  return async () => {
    if (Date.now() - since < SLICE_MS) return;
    await new Promise((r) => setTimeout(r, 0));
    since = Date.now();
  };
}
