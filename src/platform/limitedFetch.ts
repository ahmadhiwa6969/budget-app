/** So long a request may go without any sign of the server. Neither the phone's fetch nor a browser's has a limit of its own. */
export const SILENCE_MS = 30_000;
/** Sending can't be seen, so a request with much to send gets the time that a very slow line needs for it: 1 KB a second. */
const SENT_PER_MS = 1;

export const NO_ANSWER = "The server didn't answer. Check your connection and try again.";
export const LOGIN_NOT_RENEWED = "Your login couldn't be renewed. Check your connection and try again.";

/** The Supabase clients take this name for a request that was ended: they don't send it again by themselves. */
const ended = (message: string) => Object.assign(new Error(message), { name: 'AbortError' });

/** An error of a Supabase client in words for the owner: it puts that name before the message. `code` and `status` are the server's, if it answered. */
export const toOwner = (e: { message?: string | null; code?: string }, status?: number): Error & { code?: string; status?: number } =>
  Object.assign(new Error((e.message ?? '').replace(/^AbortError: /, '')), e.code ? { code: e.code } : {}, status ? { status } : {});

/** The answer with its whole body. `onPart` is called for each part of it that arrives. */
async function received(res: Response, onPart: () => void): Promise<Response> {
  const { status, statusText, headers } = res;
  const reader = res.body?.getReader();
  if (!reader) return new Response((await res.text()) || null, { status, statusText, headers });
  const parts: Uint8Array[] = [];
  let length = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    onPart();
    parts.push(value);
    length += value.byteLength;
  }
  const bytes = new Uint8Array(length);
  let at = 0;
  for (const part of parts) {
    bytes.set(part, at);
    at += part.byteLength;
  }
  return new Response(length ? new TextDecoder().decode(bytes) : null, { status, statusText, headers });
}

/**
 * `fetch` for answers of text. It ends the request when the server is silent for SILENCE_MS, but not one whose answer keeps arriving.
 * It gives the answer only when that is there as a whole: the login's client takes a refusal that it can't read to the end for a
 * lost session, and signs out.
 */
export const limitedFetch: typeof fetch = async (input, init) => {
  const request = new AbortController();
  let end: (e: Error) => void = () => {};
  const isEnded = new Promise<never>((_, reject) => {
    end = (e) => {
      reject(e);
      request.abort();
    };
  });
  let timer: ReturnType<typeof setTimeout> | undefined;
  const wait = (ms: number) => {
    clearTimeout(timer);
    if (!request.signal.aborted) timer = setTimeout(() => end(ended(NO_ANSWER)), ms);
  };
  const stop = init?.signal;
  const onStop = () => end(ended('The request was ended.'));
  async function send(): Promise<Response> {
    const res = await fetch(input, { ...init, signal: request.signal });
    wait(SILENCE_MS);
    return received(res, () => wait(SILENCE_MS));
  }
  stop?.addEventListener('abort', onStop);
  try {
    if (stop?.aborted) throw ended('The request was ended.');
    wait(SILENCE_MS + (typeof init?.body === 'string' ? init.body.length / SENT_PER_MS : 0));
    // Nobody waits for the platform to notice that it was ended.
    return await Promise.race([send(), isEnded]);
  } finally {
    clearTimeout(timer);
    stop?.removeEventListener('abort', onStop);
  }
};

/**
 * What each request of the Supabase client goes through.
 * - Login, and its renewal: limited. A renewal that is ended counts as a lost connection, which keeps the session.
 * - Tables and functions: limited, and never sent as nobody. The client does that when it can't renew the login, and the server then
 *   answers as if there were no rows: the budget would look empty, or as if there were none.
 * - Photos: as they are. They have limits of their own (receiptRemote.ts), and aren't text.
 */
export function supabaseFetch(url: string, anonKey: string): typeof fetch {
  const base = url.replace(/\/+$/, '');
  return async (input, init) => {
    const to = typeof input === 'string' ? input : input instanceof URL ? input.href : input.url;
    if (to.startsWith(`${base}/rest/`)) {
      if (new Headers(init?.headers).get('Authorization') === `Bearer ${anonKey}`) throw ended(LOGIN_NOT_RENEWED);
      return limitedFetch(input, init);
    }
    return to.startsWith(`${base}/auth/`) ? limitedFetch(input, init) : fetch(input, init);
  };
}
