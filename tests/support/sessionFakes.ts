import Database from 'better-sqlite3';
import { drizzle } from 'drizzle-orm/better-sqlite3';
import { migrate } from 'drizzle-orm/better-sqlite3/migrator';
import { setSetting } from '../../src/data/sqliteRepository';

type FakeUser = { id: string; email: string | null };

/** Minimal stand-in for the parts of SupabaseClient the session uses. */
export function fakeSupabase(
  /** Read on every call, so a test can change `members` / `lookupError` later (e.g. back online). */
  opts: { user?: FakeUser | null; members?: { budget_id: string }[]; lookupError?: boolean } = {},
) {
  let listener: ((event: string, session: unknown) => void) | null = null;
  const emit = (event: string, user: FakeUser | null) =>
    listener?.(event, user ? { user, access_token: 't' } : null);
  const client = {
    auth: {
      onAuthStateChange: jest.fn((cb: (event: string, session: unknown) => void) => {
        listener = cb;
        Promise.resolve().then(() => emit('INITIAL_SESSION', opts.user ?? null));
        return { data: { subscription: { unsubscribe: jest.fn(() => (listener = null)) } } };
      }),
      signInWithPassword: jest.fn(async ({ email }: { email: string }) => {
        const user = { id: `id-${email}`, email };
        return { data: { user, session: { user } }, error: null };
      }),
      signOut: jest.fn(async () => {
        emit('SIGNED_OUT', null);
        return { error: null };
      }),
    },
    from: jest.fn((_table: string) => {
      const reply = (members: { budget_id: string }[]) => async () =>
        opts.lookupError
          ? { data: null, error: { message: 'TypeError: Network request failed' }, status: 0 }
          : { data: members, error: null };
      return {
        select: () => ({
          // Unordered: whatever order the rows happen to be in (as Postgres would without ORDER BY).
          limit: reply(opts.members ?? []),
          order: (col: 'budget_id') => ({
            limit: reply([...(opts.members ?? [])].sort((a, b) => (a[col] < b[col] ? -1 : a[col] > b[col] ? 1 : 0))),
          }),
        }),
      };
    }),
    rpc: jest.fn(async () => ({ data: null, error: null })),
  };
  return client;
}

/**
 * Device DB driver backed by in-memory better-sqlite3. `seed` settings and the `prepare` hook
 * apply to the first opened db only (the "existing" device data).
 */
export function testDeviceDb(seed: Record<string, string> = {}, prepare?: (db: any) => Promise<void>) {
  const opened: any[] = [];
  return {
    opened,
    open: jest.fn(async () => {
      const db = drizzle(new Database(':memory:'));
      migrate(db, { migrationsFolder: './drizzle' });
      if (opened.length === 0) {
        for (const [k, v] of Object.entries(seed)) await setSetting(db, k, v);
        await prepare?.(db);
      }
      opened.push(db);
      return db as any;
    }),
    destroy: jest.fn(async (_db: unknown) => {}),
  };
}

/** A sync engine double with a controllable syncNow. */
export function fakeSyncEngine() {
  return {
    syncNow: jest.fn(async () => ({ status: 'idle' as const, pushed: 0, pulled: 0 })),
    start: jest.fn(),
    stop: jest.fn(),
    status$: {
      subscribe(cb: (s: string) => void) {
        cb('idle');
        return () => {};
      },
    },
    status: 'idle' as const,
    lastError: null,
    lastSyncedAt: null,
  };
}
