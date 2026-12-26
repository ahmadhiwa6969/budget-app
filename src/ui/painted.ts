/** Long enough for the phone to show what was just set, before work that may keep it from drawing. */
const PAINT_MS = 100;

export const painted = () => new Promise<void>((resolve) => requestAnimationFrame(() => setTimeout(resolve, PAINT_MS)));
