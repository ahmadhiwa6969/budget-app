import type { AuthChangeEvent, SupabaseClient, User } from '@supabase/supabase-js';
import { makeRedirectUri } from 'expo-auth-session';
import * as Linking from 'expo-linking';
import { type Href, useRouter, useSegments } from 'expo-router';
import * as WebBrowser from 'expo-web-browser';
import React, { createContext, useContext, useEffect, useMemo, useRef, useState } from 'react';
import { Platform } from 'react-native';
import { uuidv7 } from 'uuidv7';
import { type DeviceDbDriver, deviceDbDriver } from '../data/deviceDb';
import { draftStore } from '../data/draftStore';
import { countUnsentPhotos } from '../data/receiptQueue';
import { createSqliteRepository, type Db, getSetting, readOutbox, setSetting } from '../data/sqliteRepository';
import type { Budget } from '../domain/types';
import { toOwner } from '../platform/limitedFetch';
import { supabase } from '../platform/supabase';
import { forgetPhotoTemps } from '../platform/pickPhoto';
import { cancelAllReminders } from '../platform/notifications';
import { clearCapture, stopCapture } from './capture/clear';
import { DATA_LEFT, dropCopies, PHOTOS_LEFT, saveUnsentBudget } from './restore/sessionCopies';
import { holdUndo } from './undo/undoOffer';
import { clearWidgets } from './widgets/clear';
import { FAKE_BUDGET_ID, FAKE_REPO } from './fakeRepo';

export type SessionUser = { id: string; email: string | null };

/** What is only on this phone. `photos` is null when they couldn't be counted, which is never the same as none. */
export type Unsent = { hasChanges: boolean; photos: number | null };
export type AccountConflict = Unsent & { oldAccount: string };

/** Thrown by signOut when local changes or photos could not be sent; retry with { force: true } to discard them. */
export class UnsyncedChangesError extends Error {
  readonly hasChanges: boolean;
  readonly photos: number | null;
  constructor({ hasChanges, photos }: Unsent) {
    super("You have changes that haven't synced.");
    this.name = 'UnsyncedChangesError';
    this.hasChanges = hasChanges;
    this.photos = photos;
  }
}

export const NOT_CONFIGURED = 'Not connected — configure Supabase';
export const BUDGET_UNREACHABLE = "Can't reach the server to load your budget.";
const LOCAL_USER: SessionUser = { id: 'local', email: null };
const KEY_BUDGET = 'budget.id';
/** '1' while a budget found through budget_members has not been downloaded by a first sync yet. */
export const KEY_DISCOVERED = 'budget.discovered';
const KEY_USER = 'auth.userId';
const KEY_EMAIL = 'auth.email';
/** So often the pictures of receipts can't be deleted before the owner may go on without that. */
const PHOTO_TRIES = 3;

/**
 * Every transition to "no signed-in user": payment capture is turned off and erased, widgets are emptied and the
 * account's bill reminders cancelled. `keepCapture`: only its work in progress is stopped.
 */
async function clearSignedOut(db: Db | null, { keepCapture = false } = {}): Promise<void> {
  if (keepCapture) stopCapture();
  else await clearCapture(db);
  await clearWidgets();
  await cancelAllReminders();
}

/** Null when nothing would be lost. */
async function findUnsent(db: Db): Promise<Unsent | null> {
  const hasChanges = (await readOutbox(db, 1)).length > 0;
  const budgetId = await getSetting(db, KEY_BUDGET);
  const photos = budgetId ? await countUnsentPhotos(db, budgetId).catch(() => null) : 0;
  return hasChanges || photos !== 0 ? { hasChanges, photos } : null;
}

type State = Pick<Session, 'ready' | 'user' | 'budgetId' | 'budgetUnknown' | 'accountConflict' | 'error' | 'canLeavePhotos'>;
const INITIAL: State = {
  ready: false,
  user: null,
  budgetId: null,
  budgetUnknown: false,
  accountConflict: null,
  error: null,
  canLeavePhotos: false,
};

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
  /**
   * Set when a different account signs in while this device holds the previous account's
   * unsynced changes or photos. Resolve with eraseAndContinue() or cancelAccountSwitch().
   */
  accountConflict: AccountConflict | null;
  /** Wipe the previous account's data (and its unsynced changes), then continue as the new user. */
  eraseAndContinue(): Promise<void>;
  /** Sign the new user out and keep the previous account's data. */
  cancelAccountSwitch(): Promise<void>;
  /** A session step failed (opening the DB, adopting a user, wiping); retrySession() re-runs it. */
  error: string | null;
  retrySession(): Promise<void>;
  /** The error is only that pictures of receipts can't be deleted, again and again: leavePhotos() goes on without that. */
  canLeavePhotos: boolean;
  leavePhotos(): Promise<void>;
  signIn(email: string, password: string): Promise<void>;
  /** confirmEmail: the account was created but needs email confirmation before signing in. */
  signUp(email: string, password: string): Promise<{ confirmEmail: boolean }>;
  signInWithGoogle(): Promise<void>;
  signOut(opts?: { force?: boolean }): Promise<void>;
  createBudget(name: string): Promise<string>;
};

/** stop() stops the engine and resolves once any in-flight sync run has finished; start() resumes it. */
type SyncBinding = {
  syncNow(): Promise<unknown>;
  /** Tries to upload the photos that wait, for a limited time. */
  sendPhotos(): Promise<void>;
  stop(): Promise<void>;
  start(): void;
};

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

/**
 * The web app's own URL: origin + expo-router base path (EXPO_BASE_URL, e.g. "/budget-app" on
 * GitHub project Pages), with a trailing slash. Auth redirects must land here, not on the bare origin.
 */
export function webAppUrl(origin: string, base: string | undefined = process.env.EXPO_BASE_URL): string {
  const path = (base ?? '').replace(/^\/+|\/+$/g, '');
  return new URL(path ? `/${path}/` : '/', origin).href;
}

const toUser = (u: User): SessionUser => ({ id: u.id, email: u.email ?? null });

export function SessionProvider({
  children,
  client = FAKE_REPO ? null : supabase,
  deviceDb,
}: {
  children: React.ReactNode;
  /** Defaults to the app's Supabase client (null when unconfigured, and in the test-only fake-repo build). */
  client?: SupabaseClient | null;
  /** Defaults to the expo-sqlite device DB on native and none on web. */
  deviceDb?: DeviceDbDriver | null;
}) {
  const native = Platform.OS !== 'web';
  const driver = deviceDb === undefined ? (native ? deviceDbDriver : null) : deviceDb;

  const [state, setState] = useState<State>(INITIAL);
  const stateRef = useRef(state);
  stateRef.current = state;
  const [db, setDb] = useState<Db | null>(null);
  const dbRef = useRef<Db | null>(null);
  const syncRef = useRef<SyncBinding | null>(null);
  const adopted = useRef<string | null>(null);
  /** A different user waiting while this device holds the previous account's unsynced changes. */
  const pending = useRef<User | null>(null);
  const retryOp = useRef<(() => Promise<void>) | null>(null);
  /** The owner pressed Sign out. Without it, a session that ends has ended on its own. */
  const isSigningOut = useRef(false);
  /** A sign-out could not delete everything: its error and Retry stay until it could. */
  const hasLeftovers = useRef(false);
  /** Pictures of receipts that couldn't be deleted: how often, and whether the owner has gone on without that. */
  const photosLeft = useRef({ tries: 0, isAccepted: false });
  const unsubAuth = useRef<(() => void) | null>(null);
  const queue = useRef<Promise<unknown>>(Promise.resolve());
  const alive = useRef(true);

  const ops = useMemo(() => {
    const patch = (p: Partial<State>) => alive.current && setState((s) => ({ ...s, ...p }));
    /** Settle the session: clears the unknown-budget, conflict and error states. */
    const update = (s: Pick<State, 'user' | 'budgetId'> & { budgetUnknown?: boolean }) =>
      patch({ ready: true, budgetUnknown: false, accountConflict: null, error: null, canLeavePhotos: false, ...s });

    /** Session changes run one at a time (auth events, sign-in, sign-out). */
    function serial<R>(fn: () => Promise<R>): Promise<R> {
      const next = queue.current.then(fn, fn);
      queue.current = next.catch(() => undefined);
      return next;
    }

    /** Run a session step; if it fails, show the error screen, whose Retry re-runs the step. */
    async function guarded(op: () => Promise<void>): Promise<void> {
      try {
        await serial(op);
      } catch (e) {
        retryOp.current = op;
        const error = e instanceof Error ? e.message : String(e);
        patch({ error, canLeavePhotos: error === PHOTOS_LEFT });
      }
    }

    async function ensureDb(): Promise<Db | null> {
      if (driver && !dbRef.current) {
        const d = await driver.open();
        dbRef.current = d;
        if (alive.current) setDb(d);
      }
      return dbRef.current;
    }

    /** The copies of the budget and the files that were shared, which belong to the data that goes. */
    async function deleteCopies(): Promise<void> {
      const left = native ? await dropCopies() : null;
      const photos = photosLeft.current;
      if (left === null) photos.tries = 0;
      if (left === null || (left === 'photos' && photos.isAccepted)) return;
      if (left === 'photos') photos.tries++;
      throw new Error(left === 'photos' && photos.tries >= PHOTO_TRIES ? PHOTOS_LEFT : DATA_LEFT);
    }

    /**
     * Destroy and recreate the device DB, and delete the copies of the budget. Signs the UI out first so nothing reads the old DB, and
     * lets an in-flight sync finish before closing it. Safe to retry after a failure.
     */
    async function wipe(): Promise<void> {
      patch({ user: null, budgetId: null, budgetUnknown: false });
      // At once, so that the form that closes now doesn't write it again. (A session that ends on its own keeps it, as it keeps the budget.)
      if (native && dbRef.current) {
        await draftStore(dbRef.current).drop();
        await forgetPhotoTemps(); // also what the camera left, which nobody sweeps while there is no budget
      }
      // Home-screen widgets and bill reminders must not keep showing the previous account's budget.
      await clearSignedOut(dbRef.current);
      await syncRef.current?.stop();
      const old = dbRef.current;
      if (!driver) return;
      if (old) {
        await driver.destroy(old);
        dbRef.current = null; // only once the old file is really gone
      }
      await ensureDb();
      await deleteCopies(); // last, so that one that can't be deleted doesn't keep the rest
    }

    async function discoverBudget(): Promise<string | null> {
      const d = dbRef.current;
      if (d) {
        const stored = await getSetting(d, KEY_BUDGET);
        if (stored) return stored;
      }
      if (!client) return null;
      // RLS returns only the signed-in user's own membership rows.
      // Ordered, so every device picks the same (oldest: uuidv7 ids sort by creation) budget.
      const { data, error } = await client.from('budget_members').select('budget_id').order('budget_id').limit(1);
      if (error) throw toOwner(error);
      const id: string | null = (data as { budget_id: string }[] | null)?.[0]?.budget_id ?? null;
      if (id && d) {
        await setSetting(d, KEY_BUDGET, id);
        await setSetting(d, KEY_DISCOVERED, '1');
      }
      return id;
    }

    /** An error is not "no budget": it leaves the budget unknown (no onboarding) until a retry. */
    async function lookUpBudget(user: SessionUser): Promise<void> {
      try {
        update({ user, budgetId: await discoverBudget() });
      } catch {
        update({ user, budgetId: null, budgetUnknown: true });
      }
    }

    async function adoptNow(user: User | null, event?: AuthChangeEvent): Promise<void> {
      if (!user) {
        adopted.current = null;
        pending.current = null;
        // The event of a sign-out often comes after it.
        if (hasLeftovers.current) patch({ user: null, budgetId: null });
        else update({ user: null, budgetId: null });
        // Opened offline with an expired login: nobody signed out, and the same account may sign in again.
        const d = dbRef.current;
        const isLoginExpired = event === 'INITIAL_SESSION' && d !== null && (await getSetting(d, KEY_USER)) !== null;
        await clearSignedOut(d, { keepCapture: isLoginExpired });
        if (native && d && !isSigningOut.current && (await getSetting(d, KEY_USER))) await saveUnsentBudget(d, await getSetting(d, KEY_BUDGET));
        return;
      }
      if (adopted.current === user.id) return;
      const d = await ensureDb();
      if (d) {
        const prev = await getSetting(d, KEY_USER);
        if (prev && prev !== user.id) {
          const unsent = await findUnsent(d);
          if (unsent) {
            // Never erase another account's unsynced changes or photos without asking.
            adopted.current = null;
            pending.current = user;
            const oldAccount = (await getSetting(d, KEY_EMAIL)) ?? 'another account';
            update({ user: null, budgetId: null });
            patch({ accountConflict: { oldAccount, ...unsent } });
            await clearSignedOut(d);
            return;
          }
          await wipe();
        } else if (!prev && !(await getSetting(d, KEY_BUDGET))) await deleteCopies(); // left behind: nobody knows whose they are
        const cur = dbRef.current!;
        await setSetting(cur, KEY_USER, user.id);
        if (user.email) await setSetting(cur, KEY_EMAIL, user.email);
      }
      pending.current = null;
      hasLeftovers.current = false;
      photosLeft.current = { tries: 0, isAccepted: false }; // this account's own sign-out asks again
      adopted.current = user.id;
      await lookUpBudget(toUser(user));
    }

    const adopt = (user: User | null, event?: AuthChangeEvent) => guarded(() => adoptNow(user, event));

    async function signOutRemote(c: SupabaseClient): Promise<void> {
      const { error } = await c.auth.signOut();
      // Offline: at least drop the session on this device.
      if (error) await c.auth.signOut({ scope: 'local' });
    }

    async function start(): Promise<void> {
      await ensureDb();
      if (!client && FAKE_REPO) {
        // Test-only web build: local-only with a fixed in-memory budget (see fakeRepo.ts).
        update({ user: LOCAL_USER, budgetId: FAKE_BUDGET_ID });
        return;
      }
      if (!client) {
        // Unconfigured: local-only on the device, sign-in screen with a notice on web.
        const budgetId = dbRef.current ? await getSetting(dbRef.current, KEY_BUDGET) : null;
        update({ user: native ? LOCAL_USER : null, budgetId: native ? budgetId : null });
        return;
      }
      if (!alive.current || unsubAuth.current) return;
      const { data } = client.auth.onAuthStateChange((event, session) => {
        // Supabase calls made inside this callback can deadlock on the auth lock: defer.
        setTimeout(() => void adopt(session?.user ?? null, event), 0);
      });
      unsubAuth.current = () => data.subscription.unsubscribe();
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

      async retrySession() {
        const op = retryOp.current;
        retryOp.current = null;
        patch({ error: null, canLeavePhotos: false });
        if (op) await guarded(op);
      },

      async leavePhotos() {
        if (!stateRef.current.canLeavePhotos) return;
        photosLeft.current.isAccepted = true;
        await session.retrySession();
      },

      eraseAndContinue: () =>
        guarded(async () => {
          const user = pending.current;
          if (!user) return;
          await wipe();
          await adoptNow(user);
        }),

      cancelAccountSwitch: () =>
        guarded(async () => {
          pending.current = null;
          if (client) await signOutRemote(client);
          update({ user: null, budgetId: null });
          await clearSignedOut(dbRef.current);
        }),

      async signIn(email, password) {
        const { data, error } = await requireClient().auth.signInWithPassword({ email: email.trim(), password });
        if (error) throw toOwner(error);
        await adopt(data.user);
      },

      async signUp(email, password) {
        const { data, error } = await requireClient().auth.signUp({
          email: email.trim(),
          password,
          // Web: the confirmation link returns to the app (with its base path), not to the Site URL.
          ...(native ? {} : { options: { emailRedirectTo: webAppUrl(window.location.origin) } }),
        });
        if (error) throw toOwner(error);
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
            options: { redirectTo: webAppUrl(window.location.origin) },
          });
          if (error) throw toOwner(error);
          return;
        }
        const redirectTo = makeRedirectUri({ scheme: 'budgetapp', path: 'auth' });
        const { data, error } = await c.auth.signInWithOAuth({
          provider: 'google',
          options: { redirectTo, skipBrowserRedirect: true },
        });
        if (error) throw toOwner(error);
        const res = await WebBrowser.openAuthSessionAsync(data.url!, redirectTo);
        if (res.type !== 'success') return; // cancelled or dismissed
        const params = Linking.parse(res.url).queryParams ?? {};
        if (params.error_description || params.error)
          throw new Error(String(params.error_description ?? params.error));
        const code = params.code;
        if (typeof code !== 'string') throw new Error('Google sign-in did not return a code.');
        const ex = await c.auth.exchangeCodeForSession(code);
        if (ex.error) throw toOwner(ex.error);
        await adopt(ex.data.user);
      },

      async signOut(opts) {
        if (!client) return; // local-only: nothing to sign out of
        const d = dbRef.current;
        // An undo that said it worked would be lost with the budget. One that runs already is finished first, so that the check sees it.
        const undo = holdUndo();
        try {
          await undo.settled;
          if (d) await syncRef.current?.syncNow().catch(() => undefined);
          if (d && !opts?.force) await syncRef.current?.sendPhotos();
          await serial(async () => {
            if (d) {
              // Stop sync and capture first, then check: nothing can land in the outbox between the check and the wipe.
              await syncRef.current?.stop();
              stopCapture();
              const unsent = opts?.force ? null : await findUnsent(d);
              if (unsent) {
                syncRef.current?.start(); // still signed in: keep syncing
                throw new UnsyncedChangesError(unsent);
              }
            }
            isSigningOut.current = true;
            await signOutRemote(client);
          });
          await guarded(async () => {
            adopted.current = null;
            hasLeftovers.current = true;
            await wipe();
            hasLeftovers.current = false;
            update({ user: null, budgetId: null });
          });
        } finally {
          isSigningOut.current = false;
          undo.release();
        }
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
          if (error) throw toOwner(error);
        }
        patch({ budgetId: id });
        return id;
      },
    };

    return { start: () => guarded(start), session };
    // The client and driver are fixed for the provider's lifetime.
  }, []);

  useEffect(() => {
    alive.current = true;
    void ops.start();
    return () => {
      alive.current = false;
      unsubAuth.current?.();
      unsubAuth.current = null;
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
 * no user → sign-in; no budget, or a budget not yet seeded → onboarding; otherwise anywhere but
 * auth/onboarding (→ Plan). `seeded` is null while that is still being read (stay put); omitted
 * means seeded. `holdOnboarding` keeps the app on onboarding while it is finishing.
 */
export function routeFor(
  s: {
    user: SessionUser | null;
    budgetId: string | null;
    budgetUnknown?: boolean;
    seeded?: boolean | null;
    holdOnboarding?: boolean;
  },
  segments: string[],
): string | null {
  const first = segments[0];
  if (!s.user) return first === '(auth)' ? null : '/sign-in';
  // Unknown budget: stay put; the root layout covers the app with the retry screen.
  if (s.budgetUnknown) return null;
  if (!s.budgetId) return first === 'onboarding' ? null : '/onboarding';
  if (s.seeded === null) return null;
  if (s.seeded === false) return first === 'onboarding' ? null : '/onboarding';
  if (s.holdOnboarding && first === 'onboarding') return null;
  return first === undefined || first === '(auth)' || first === 'onboarding' || first === 'auth' ? '/plan' : null;
}

/** Root-layout guard: keeps the current route consistent with the session. */
export function useSessionRedirect(extra: { seeded?: boolean | null; holdOnboarding?: boolean } = {}): void {
  const s = useSession();
  const segments = useSegments() as string[];
  const router = useRouter();
  const path = segments.join('/');
  useEffect(() => {
    if (!s.ready) return;
    const to = routeFor({ ...s, ...extra }, path ? path.split('/') : []);
    if (to) router.replace(to as Href);
  }, [s.ready, s.user, s.budgetId, s.budgetUnknown, extra.seeded, extra.holdOnboarding, path]);
}
