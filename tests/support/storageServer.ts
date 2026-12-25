import { StorageClient } from '@supabase/storage-js';
import type { TestPg } from './pglite';

/**
 * The part of Supabase's Storage API that receipts use, over the tables and rules in Postgres, behind the real client. What it
 * answers is from the sources of github.com/supabase/storage: the reason is in the body, and the HTTP status is 400 for nearly all.
 * Requests run as the user of the database session. `isOld`: errors without `code`, as servers gave them before.
 */
export function storageServer(pg: TestPg) {
  const files = new Map<string, Uint8Array>();
  const state = {
    log: [] as string[],
    /** Requests that were ended from here. As in the app, nobody hears of an answer after that. */
    aborted: [] as string[],
    /** How many are under way, and the most that ever were at once. */
    open: 0,
    maxOpen: 0,
    /** Called before each request; it can wait, throw as a lost connection does, or give another answer. */
    before: async (_what: string): Promise<Response | void> => {},
    /** Called when the server is done, before the answer arrives. */
    after: async (_what: string): Promise<Response | void> => {},
    isOld: false,
  };
  const fail = (status: number, code: string, error: string, message: string) =>
    new Response(JSON.stringify({ statusCode: `${status}`, ...(state.isOld ? {} : { code }), error, message }), { status: status === 500 ? 500 : 400 });
  const ok = (body: unknown) => new Response(JSON.stringify(body), { status: 200 });

  async function answer(method: string, path: string, init: RequestInit): Promise<Response> {
    if (method === 'DELETE') {
      const { prefixes } = JSON.parse(init.body as string) as { prefixes: string[] };
      await pg.query(`select set_config('storage.allow_delete_query', 'true', false)`);
      const { rows } = await pg.query<{ name: string }>(`delete from storage.objects where bucket_id = $1 and name = any($2) returning name`, [path, prefixes]);
      for (const r of rows) files.delete(r.name);
      return ok(rows);
    }
    const [, bucket, name] = /^([^/]+)\/(.*)$/.exec(path)!;
    if (method === 'GET') {
      const { rows } = await pg.query('select 1 from storage.objects where bucket_id = $1 and name = $2', [bucket, name]);
      if (!rows.length) return fail(404, 'NoSuchKey', 'not_found', 'Object not found');
      return new Response(files.get(name) as BodyInit, { status: 200, headers: { 'content-type': 'image/jpeg' } });
    }
    const body = new Uint8Array(init.body as ArrayBuffer);
    const type = new Headers(init.headers).get('content-type');
    if (type !== 'image/jpeg') return fail(415, 'InvalidMimeType', 'invalid_mime_type', `mime type ${type} is not supported`);
    if (body.length > 2 * 1024 * 1024) return fail(413, 'EntityTooLarge', 'Payload too large', 'The object exceeded the maximum allowed size');
    try {
      await pg.query('insert into storage.objects (bucket_id, name) values ($1, $2)', [bucket, name]);
    } catch (e) {
      const { code } = e as { code?: string };
      if (code === '23505') return fail(409, 'KeyAlreadyExists', 'Duplicate', 'The resource already exists');
      if (code === '42501') return fail(403, 'AccessDenied', 'Unauthorized', 'new row violates row-level security policy');
      if (code === '23503') return fail(404, 'NoSuchBucket', 'Bucket not found', 'Bucket not found');
      throw e;
    }
    files.set(name, body);
    return ok({ Id: 'x', Key: path });
  }

  const fetcher = async (url: string, init: RequestInit = {}) => {
    const method = init.method ?? 'GET';
    const path = decodeURIComponent(url.split('/object/')[1]);
    const what = method === 'DELETE' ? `DELETE ${(JSON.parse(init.body as string).prefixes as string[]).join(' ')}` : `${method} ${path.replace(/^receipts\//, '')}`;
    state.log.push(what);
    const { signal } = init;
    if (signal?.aborted) throw new DOMException('Aborted', 'AbortError');
    state.maxOpen = Math.max(state.maxOpen, ++state.open);
    const ended = new Promise<never>((_, reject) => {
      signal?.addEventListener('abort', () => {
        state.aborted.push(what);
        reject(new DOMException('Aborted', 'AbortError'));
      });
    });
    const work = async () => {
      const instead = await state.before(what);
      if (instead) return instead;
      if (signal?.aborted) throw new Error('It never got to the server.');
      const answered = await answer(method, path, init);
      return (await state.after(what)) ?? answered;
    };
    return Promise.race([work(), ended]).finally(() => state.open--);
  };
  return {
    client: new StorageClient('http://server/storage/v1', {}, fetcher as typeof fetch),
    files,
    state,
    fail,
    reset() {
      files.clear();
      Object.assign(state, { log: [], aborted: [], open: 0, maxOpen: 0, before: async () => {}, after: async () => {}, isOld: false });
    },
  };
}
export type StorageServer = ReturnType<typeof storageServer>;
