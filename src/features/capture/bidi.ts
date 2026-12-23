const RTL_LETTER = /[\u0590-\u08FF\uFB1D-\uFDFF\uFE70-\uFEFC]/;
const LETTER = /\p{L}/u;

/** A name for the middle of an English line. An Arabic one would otherwise pull the digits after it to its other side. */
export const isolated = (name: string): string => (RTL_LETTER.test(name) ? `\u2068${name}\u2069` : name);

/**
 * The style of a message, by its first letter. Android sets the direction by itself but still starts Arabic at the left
 * unless it is told.
 */
export const messageDirection = (text: string) =>
  ({ writingDirection: 'auto', textAlign: RTL_LETTER.test(LETTER.exec(text)?.[0] ?? '') ? 'right' : 'left' }) as const;
