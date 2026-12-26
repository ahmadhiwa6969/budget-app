import { uuidv5 } from '../uuid5';

const CAPTURE_NAMESPACE = '5d0c7a52-93d4-4c1b-9e0e-7f4b1a6c2d38';

/** The last time that a uuid of version 7 can hold. */
const MAX_MS = 2 ** 48 - 1;
/** Where the version stands. After it come 74 bits of the hash. */
const VERSION_AT = 14;
const isTimed = (id: string) => id.length === 36 && id[VERSION_AT] === '7';

/** `head`: the first 48 bits in hex. Laid out as version 7, like the ids of all other payments, so that rows of one minute sort by it. */
const timed = (head: string, hash: string): string => `${head.slice(0, 8)}-${head.slice(8)}-7${hash.slice(VERSION_AT + 1)}`;

type Post = { pkg: string; key: string; when: number; text: string; postedAt: number };

/** The id of a post, and of the payment that it becomes: the time it arrived, and then what makes it that post. */
export function capturedId(budgetId: string, { pkg, key, when, text, postedAt }: Post): string {
  const ms = Number.isFinite(postedAt) ? Math.min(Math.max(Math.floor(postedAt), 0), MAX_MS) : 0;
  return timed(ms.toString(16).padStart(12, '0'), uuidv5(`${budgetId}|${pkg}|${key}|${when}|${text}`, CAPTURE_NAMESPACE));
}

/**
 * Equal for two ids of the same post. An app can show a post again at another time, and earlier versions of Budget gave it the hash
 * alone for an id.
 */
export const samePost = (id: string): string => (id.length === 36 ? id.slice(VERSION_AT + 1) : id);

/** The id of the other leg of the transfer that a message becomes. */
export function otherLegId(id: string): string {
  const hash = uuidv5(`${id}|to`, CAPTURE_NAMESPACE);
  return isTimed(id) ? timed(id.slice(0, 8) + id.slice(9, 13), hash) : hash;
}
