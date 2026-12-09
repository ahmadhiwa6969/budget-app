import type { SupabaseClient, User } from '@supabase/supabase-js';
import { makeRedirectUri } from 'expo-auth-session';
import * as Linking from 'expo-linking';
import { type Href, useRouter, useSegments } from 'expo-router';
import * as WebBrowser from 'expo-web-browser';
import React, { createContext, useContext, useEffect, useMemo, useRef, useState } from 'react';
import { Platform } from 'react-native';
import { uuidv7 } from 'uuidv7';
import { type DeviceDbDriver, deviceDbDriver } from '../data/deviceDb';
import { createSqliteRepository, type Db, getSetting, readOutbox, setSetting } from '../data/sqliteRepository';
import type { Budget } from '../domain/types';
import { supabase } from '../platform/supabase';

export type SessionUser = { id: string; email: string | null };

/** Thrown by signOut when local changes could not be pushed; retry with { force: true } to discard them. */
export class UnsyncedChangesError extends Error {
  constructor() {
    super("You have changes that haven't synced.");
    this.name = 'UnsyncedChangesError';
  }
}

export const NOT_CONFIGURED = "Cloud sign-in isn't configured yet.";
export const BUDGET_UNREACHABLE = "Can't reach the server to load your budget.";
const LOCAL_USER: SessionUser = { id: 'local', email: null };
const KEY_BUDGET = 'budget.id';
const KEY_USER = 'auth.userId';

export type Session = {
  /** False until the device DB is open and the initial auth state is known. */
  ready: boolean;
  /** True when Supabase is configured (sign-in and, on Android, sync are available). */
  cloud: boolean;
  user: SessionUser | null;
  budgetId: string | null;
  /**
   * True when the budget lookup failed (offline / server error): the user may or may not have a
   * budget, so the app shows a retry screen instead of onboarding and createBudget refuses.
   */
  budgetUnknown: boolean;
  /** Retry the budget lookup (used by the "can't reach the server" screen). */
  retryBudget(): Promise<void>;
  signIn(email: string, password: string): Promise<void>;
  /** confirmEmail: the account was created but needs email confirmation before signing in. */
  signUp(email: string, password: string): Promise<{ confirmEmail: boolean }>;
  signInWithGoogle(): Promise<void>;
  signOut(opts?: { force?: boolean }): Promise<void>;
  createBudget(name: string): Promise<string>;
};

type SyncBinding = { syncNow(): Promise<unknown>; stop(): void };

/** Infrastructure for the data layer (src/features/data.tsx); screens use useSession(). */
export type SessionInternals = {
  native: boolean;
  db: Db | null;
  client: SupabaseClient | null;
  /** The data layer registers its sync engine so signOut can flush and stop it. */
  bindSync(b: SyncBinding): () => void;
};

const SessionCtx = createContext<Session | null>(null);
const InternalsCtx = createContext<SessionInternals | null>(null);

export function useSession(): Session {
  const s = useContext(SessionCtx);
  if (!s) throw new Error('useSession must be used inside <SessionProvider>');
  return s;
}

export function useSessionInternals(): SessionInternals {
  const s = useContext(InternalsCtx);
  if (!s) throw new Error('useSessionInternals must be used inside <SessionProvider>');
  return s;
}

const toUser = (u: User): SessionUser => ({ id: u.id, email: u.email ?? null });

export function SessionProvider({
  children,
  client = supabase,
  deviceDb,
}: {
  children: React.ReactNode;
  /** Defaults to the app's Supabase client (null when unconfigured). */
  client?: SupabaseClient | null;
  /** Defaults to the expo-sqlite device DB on native and none on web. */
  deviceDb?: DeviceDbDriver | null;
}) {
  const native = Platform.OS !== 'web';
  const driver = deviceDb === undefined ? (native ? deviceDbDriver : null) : deviceDb;

  type State = { ready: boolean; user: SessionUser | null; budgetId: string | null; budgetUnknown: boolean };
  const [state, setState] = useState<State>({ ready: false, user: null, budgetId: null, budgetUnknown: false });
  const stateRef = useRef(state);
  stateRef.current = state;
  const [db, setDb] = useState<Db | null>(null);
  const dbRef = useRef<Db | null>(null);
  const syncRef = useRef<SyncBinding | null>(null);
  const adopted = useRef<string | null>(null);
  const queue = useRef<Promise<unknown>>(Promise.resolve());
  const alive = useRef(true);

  const ops = useMemo(() => {
    const update = (s: Omit<State, 'budgetUnknown'> & { budgetUnknown?: boolean }) =>
      alive.current && setState({ budgetUnknown: false, ...s });

    /** Session changes run one at a time (auth events, sign-in, sign-out). */
    function serial<R>(fn: () => Promise<R>): Promise<R> {
      const next = queue.current.then(fn, fn);
      queue.current = next.catch(() => undefined);
      return next;
    }

    /** Destroy and recreate the device DB. Signs the UI out first so nothing reads the old DB. */
    async function wipe(): Promise<void> {
      if (alive.current) setState((s) => ({ ...s, user: null, budgetId: null, budgetUnknown: false }));
      syncRef.current?.stop();
      const old = dbRef.current;
      if (!driver || !old) return;
      dbRef.current = null;
      await driver.destroy(old);
      const fresh = await driver.open();
      dbRef.current = fresh;
      if (alive.current) setDb(fresh);
    }

    async function discoverBudget(): Promise<string | null> {
      const d = dbRef.current;
      if (d) {
        const stored = await getSetting(d, KEY_BUDGET);
        if (stored) return stored;
      }
      if (!client) return null;
      // RLS returns only the signed-in user's own membership rows.
      const { data, error } = await client.from('budget_members').select('budget_id').limit(1);
      if (error) throw new Error(error.message);
      const id: string | null = (data as { budget_id: string }[] | null)?.[0]?.budget_id ?? null;
      if (id && d) await setSetting(d, KEY_BUDGET, id);
      return id;
    }

    const adopt = (user: User | null) =>
      serial(async () => {
        if (!user) {
          adopted.current = null;
          update({ ready: true, user: null, budgetId: null });
          return;
        }
        if (adopted.current === user.id) return;
        if (dbRef.current) {
          const prev = await getSetting(dbRef.current, KEY_USER);
          if (prev && prev !== user.id) await wipe();
          await setSetting(dbRef.current!, KEY_USER, user.id);
        }
        adopted.current = user.id;
        await lookUpBudget(toUser(user));
      });

    /** An error is not "no budget": it leaves the budget unknown (no onboarding) until a retry. */
    async function lookUpBudget(user: SessionUser): Promise<void> {
      try {
        update({ ready: true, user, budgetId: await discoverBudget() });
      } catch {
        update({ ready: true, user, budgetId: null, budgetUnknown: true });
      }
    }

    async function init(): Promise<() => void> {
      if (driver) {
        const d = await driver.open();
        dbRef.current = d;
        if (alive.current) setDb(d);
      }
      if (!client) {
        // Unconfigured: local-only on the device, sign-in screen with a notice on web.
        const budgetId = dbRef.current ? await getSetting(dbRef.current, KEY_BUDGET) : null;
        update({ ready: true, user: native ? LOCAL_USER : null, budgetId: native ? budgetId : null });
        return () => {};
      }
      if (!alive.current) return () => {};
      const { data } = client.auth.onAuthStateChange((_event, session) => {
        // Supabase calls made inside this callback can deadlock on the auth lock: defer.
        setTimeout(() => void adopt(session?.user ?? null), 0);
      });
      return () => data.subscription.unsubscribe();
    }

    function requireClient(): SupabaseClient {
      if (!client) throw new Error(NOT_CONFIGURED);
      return client;
    }

    const session: Omit<Session, keyof State> = {
      cloud: client != null,

      retryBudget: () =>
        serial(async () => {
          const s = stateRef.current;
          if (alive.current && s.user && s.budgetUnknown) await lookUpBudget(s.user);
        }),

      async signIn(email, password) {
        const { data, error } = await requireClient().auth.signInWithPassword({ email: email.trim(), password });
        if (error) throw new Error(error.message);
        await adopt(data.user);
      },

      async signUp(email, password) {
        const { data, error } = await requireClient().auth.signUp({ email: email.trim(), password });
        if (error) throw new Error(error.message);
        if (!data.session) return { confirmEmail: true };
        await adopt(data.user);
        return { confirmEmail: false };
      },

      async signInWithGoogle() {
        const c = requireClient();
        if (!native) {
          // Web: a plain redirect; the client picks the code up from the URL on return.
          const { error } = await c.auth.signInWithOAuth({
            provider: 'google',
            options: { redirectTo: window.location.origin },
          });
          if (error) throw new Error(error.message);
          return;
        }
        const redirectTo = makeRedirectUri({ scheme: 'budgetapp', path: 'auth' });
        const { data, error } = await c.auth.signInWithOAuth({
          provider: 'google',
          options: { redirectTo, skipBrowserRedirect: true },
        });
        if (error) throw new Error(error.message);
        const res = await WebBrowser.openAuthSessionAsync(data.url!, redirectTo);
        if (res.type !== 'success') return; // cancelled or dismissed
        const params = Linking.parse(res.url).queryParams ?? {};
        if (params.error_description || params.error)
          throw new Error(String(params.error_description ?? params.error));
        const code = params.code;
        if (typeof code !== 'string') throw new Error('Google sign-in did not return a code.');
        const ex = await c.auth.exchangeCodeForSession(code);
        if (ex.error) throw new Error(ex.error.message);
        await adopt(ex.data.user);
      },

      async signOut(opts) {
        if (!client) return; // local-only: nothing to sign out of
        const d = dbRef.current;
        if (d) {
          await syncRef.current?.syncNow().catch(() => undefined);
          if (!opts?.force && (await readOutbox(d, 1)).length > 0) throw new UnsyncedChangesError();
        }
        await serial(async () => {
          const { error } = await client.auth.signOut();
          // Offline: at least drop the session on this device.
          if (error) await client.auth.signOut({ scope: 'local' });
          adopted.current = null;
          await wipe();
          update({ ready: true, user: null, budgetId: null });
        });
      },

      async createBudget(name) {
        // The user may already have a budget we could not see: never create a duplicate.
        if (stateRef.current.budgetUnknown) throw new Error(BUDGET_UNREACHABLE);
        const id = uuidv7();
        const d = dbRef.current;
        if (d) {
          // The remote budget is created by sync (ensureBudget → create_budget) on first push.
          await createSqliteRepository(d, id).upsert<Budget>('budgets', { name: name.trim(), baseCurrency: 'IQD' });
          await setSetting(d, KEY_BUDGET, id);
        } else {
          const { error } = await requireClient().rpc('create_budget', { p_id: id, p_name: name.trim() });
          if (error) throw new Error(error.message);
        }
        if (alive.current) setState((s) => ({ ...s, budgetId: id }));
        return id;
      },
    };

    return { init, session };
    // The client and driver are fixed for the provider's lifetime.
  }, []);

  useEffect(() => {
    alive.current = true;
    let cleanup: (() => void) | null = null;
    ops
      .init()
      .then((c) => {
        if (alive.current) cleanup = c;
        else c();
      })
      .catch((e) => {
        console.error('Session start failed:', e);
        if (alive.current) setState({ ready: true, user: null, budgetId: null, budgetUnknown: false });
      });
    return () => {
      alive.current = false;
      cleanup?.();
    };
  }, [ops]);

  const value = useMemo<Session>(() => ({ ...ops.session, ...state }), [ops, state]);
  const internals = useMemo<SessionInternals>(
    () => ({
      native,
      db,
      client,
      bindSync(b) {
        syncRef.current = b;
        return () => {
          if (syncRef.current === b) syncRef.current = null;
        };
      },
    }),
    [native, db, client],
  );

  return (
    <SessionCtx.Provider value={value}>
      <InternalsCtx.Provider value={internals}>{children}</InternalsCtx.Provider>
    </SessionCtx.Provider>
  );
}

// ---------------------------------------------------------------- routing

/**
 * Where the app must be for this session, or null if the current route is fine:
 * no user → sign-in; no budget → onboarding; otherwise anywhere but auth/onboarding (→ Plan).
 */
export function routeFor(
  s: { user: SessionUser | null; budgetId: string | null; budgetUnknown?: boolean },
  segments: string[],
): string | null {
  const first = segments[0];
  if (!s.user) return first === '(auth)' ? null : '/sign-in';
  // Unknown budget: stay put; the root layout covers the app with the retry screen.
  if (s.budgetUnknown) return null;
  if (!s.budgetId) return first === 'onboarding' ? null : '/onboarding';
  return first === undefined || first === '(auth)' || first === 'onboarding' || first === 'auth' ? '/plan' : null;
}

/** Root-layout guard: keeps the current route consistent with the session. */
export function useSessionRedirect(): void {
  const s = useSession();
  const segments = useSegments() as string[];
  const router = useRouter();
  const path = segments.join('/');
  useEffect(() => {
    if (!s.ready) return;
    const to = routeFor(s, path ? path.split('/') : []);
    if (to) router.replace(to as Href);
  }, [s.ready, s.user, s.budgetId, s.budgetUnknown, path]);
}
