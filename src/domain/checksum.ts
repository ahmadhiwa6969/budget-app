import type { Pause } from './pacer';

/**
 * The checksum of an export (restore spec, Ruling 12), so that a restore notices a row that went missing or a value that
 * changed by accident. It is no protection against someone who changes a file on purpose.
 *
 * It is made from what the file says, not from how it is written: white space, the order of the names in an object and
 * escaped characters don't count. The order of the rows does. **It must never give another result for the same content**, or
 * backups that exist would be refused as damaged.
 *
 * Every step is one-to-one in `h`, so a single changed character is always noticed, and any other damage in all but about one
 * of four billion cases. Plain numbers rather than Math.imul: in Hermes that is a call for every character. `h * 1000003` stays
 * below 2^53, so it is exact.
 */
const step = (h: number, n: number) => (h * 1000003 + n) | 0;
/** Brings the high bits down, which a multiplication only moves up. */
const mix = (h: number) => h ^ (h >>> 15);

/** How many texts are kept; about 1 MB. */
const MOST_SEEN = 10_000;

// What kind of value follows, or that one ended. No character has a number below 0.
const [END, NULL, TRUE, FALSE, NUMBER, TEXT, LIST, OBJECT] = [-1, -2, -3, -4, -5, -6, -7, -8];

const isHigh = (c: number) => c >= 0xd800 && c <= 0xdbff;
const isLow = (c: number) => c >= 0xdc00 && c <= 0xdfff;

/**
 * A text as one number. Half an emoji has no form in a file: some engines write an escape, others a replacement character.
 * So neither counts, and the app's own export is never refused for one. Character codes and no regular expression: Babel
 * rewrites one with the flag `u` for some builds, and then it matches something else.
 */
function numberOf(text: string): number {
  let h = 0;
  for (let i = 0; i < text.length; i++) {
    const c = text.charCodeAt(i);
    if (c >= 0xd800) {
      if (isHigh(c) && i + 1 < text.length && isLow(text.charCodeAt(i + 1))) {
        h = step(step(h, c), text.charCodeAt(++i)); // a whole one
        continue;
      }
      if (c <= 0xdfff || c === 0xfffd) continue;
    }
    h = (h * 1000003 + c) | 0; // `step`, without a call for every character
  }
  return mix(step(h, END));
}

/** The checksum of everything in `file` but its `checksum`: 8 hexadecimal digits. */
export async function checksumOf(file: Record<string, unknown>, pause: Pause): Promise<string> {
  // Most texts come again and again: the names of the columns, and the ids of the budget, accounts, payees and categories.
  const seen = new Map<string, number>();
  const known = (text: string): number => {
    let n = seen.get(text);
    if (n === undefined) {
      n = numberOf(text);
      if (seen.size < MOST_SEEN) seen.set(text, n);
    }
    return n;
  };
  const add = (h: number, v: unknown): number => {
    if (typeof v === 'string') return mix(step(step(h, TEXT), known(v)));
    if (typeof v === 'number') return mix(step(step(h, NUMBER), numberOf(String(v)))); // −0 is '0', as in JSON
    if (v === null) return mix(step(h, NULL));
    if (typeof v === 'boolean') return mix(step(h, v ? TRUE : FALSE));
    if (Array.isArray(v)) return mix(step(v.reduce<number>(add, step(h, LIST)), END));
    const o = v as Record<string, unknown>;
    let x = step(h, OBJECT);
    // As in JSON, a name without a value isn't there. An id is there once or twice, so it isn't kept.
    for (const name of Object.keys(o).sort()) {
      const value = o[name];
      if (value === undefined) continue;
      x = step(x, known(name));
      x = name === 'id' && typeof value === 'string' ? mix(step(step(x, TEXT), numberOf(value))) : add(x, value);
    }
    return mix(step(x, END));
  };

  let h = 0;
  for (const name of Object.keys(file).sort()) {
    if (name === 'checksum') continue;
    h = step(h, known(name));
    const v = file[name];
    if (Array.isArray(v)) {
      h = step(h, LIST);
      for (let i = 0; i < v.length; i++) {
        if (i % 64 === 63) await pause();
        h = add(h, v[i]);
      }
      h = mix(step(h, END));
    } else h = add(h, v);
  }
  return (h >>> 0).toString(16).padStart(8, '0');
}
