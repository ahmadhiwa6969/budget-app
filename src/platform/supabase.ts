import { createClient, type SupabaseClient } from '@supabase/supabase-js';
import * as SecureStore from 'expo-secure-store';
import { Platform } from 'react-native';
import { supabaseFetch } from './limitedFetch';

type AuthStorage = {
  getItem(key: string): Promise<string | null>;
  setItem(key: string, value: string): Promise<void>;
  removeItem(key: string): Promise<void>;
};

// SecureStore values are limited to ~2 KB and a Supabase session is often larger, so values are
// split into chunks: `<key>` holds the chunk count, `<key>.<i>` the chunks.
const CHUNK = 1000;

export const secureStoreAdapter: AuthStorage = {
  async getItem(key) {
    const count = Number(await SecureStore.getItemAsync(key));
    if (!count) return null;
    let value = '';
    for (let i = 0; i < count; i++) {
      const part = await SecureStore.getItemAsync(`${key}.${i}`);
      if (part === null) return null;
      value += part;
    }
    return value;
  },
  async setItem(key, value) {
    const prev = Number(await SecureStore.getItemAsync(key)) || 0;
    const count = Math.max(1, Math.ceil(value.length / CHUNK));
    for (let i = 0; i < count; i++) {
      await SecureStore.setItemAsync(`${key}.${i}`, value.slice(i * CHUNK, (i + 1) * CHUNK));
    }
    for (let i = count; i < prev; i++) await SecureStore.deleteItemAsync(`${key}.${i}`);
    await SecureStore.setItemAsync(key, String(count));
  },
  async removeItem(key) {
    const prev = Number(await SecureStore.getItemAsync(key)) || 0;
    for (let i = 0; i < prev; i++) await SecureStore.deleteItemAsync(`${key}.${i}`);
    await SecureStore.deleteItemAsync(key);
  },
};

/** localStorage on web; a no-op when it is absent (static rendering). */
const webStorage: AuthStorage = {
  async getItem(key) {
    return typeof localStorage === 'undefined' ? null : localStorage.getItem(key);
  },
  async setItem(key, value) {
    if (typeof localStorage !== 'undefined') localStorage.setItem(key, value);
  },
  async removeItem(key) {
    if (typeof localStorage !== 'undefined') localStorage.removeItem(key);
  },
};

export function createSupabaseClientFor(url: string, anonKey: string): SupabaseClient {
  return createClient(url, anonKey, {
    auth: {
      storage: Platform.OS === 'web' ? webStorage : secureStoreAdapter,
      persistSession: true,
      autoRefreshToken: true,
      detectSessionInUrl: Platform.OS === 'web',
      // PKCE: OAuth redirects carry a `code` that the app exchanges for a session (native and web).
      flowType: 'pkce',
    },
    global: { fetch: supabaseFetch(url, anonKey) },
  });
}

// Static process.env access so Expo inlines the EXPO_PUBLIC_ values at build time.
const url = process.env.EXPO_PUBLIC_SUPABASE_URL;
const anonKey = process.env.EXPO_PUBLIC_SUPABASE_ANON_KEY;

/** False when the env vars are missing: the app then runs local-only (no sign-in, no sync). */
export const isSupabaseConfigured = Boolean(url && anonKey);

export const supabase: SupabaseClient | null = isSupabaseConfigured
  ? createSupabaseClientFor(url!, anonKey!)
  : null;
