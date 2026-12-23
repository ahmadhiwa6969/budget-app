import { canBeName } from './text';
import type { CaptureToken, NameRange } from './types';

/** `Ali → Sara` is two people. Guillemets are never part of a name anyway. */
const ARROW = /[\u2190-\u21FF\u2794-\u27BE\u27F0-\u27FF\u2900-\u297F\u2B00-\u2B11]/;

/**
 * The name after a tap on token `at`: that word, or, when one word is chosen, everything between the two. A tap on the
 * only chosen word clears it. Where no name can reach from one word to the other, the tap starts again. Undefined when
 * the tap does nothing, as on an amount or an arrow.
 */
export function tapName(tokens: CaptureToken[], name: NameRange | null, at: number): NameRange | null | undefined {
  const isName = (r: NameRange) => {
    const words = tokens.slice(r.from, r.to + 1);
    return canBeName(words) && !words.some((t) => ARROW.test(t.norm));
  };
  if (name && name.from === name.to) {
    if (name.from === at) return null;
    const range = { from: Math.min(name.from, at), to: Math.max(name.from, at) };
    if (isName(range)) return range;
  }
  const word = { from: at, to: at };
  return isName(word) ? word : undefined;
}
