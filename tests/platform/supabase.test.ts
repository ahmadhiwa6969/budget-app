const mockStore = new Map<string, string>();
jest.mock('expo-secure-store', () => ({
  getItemAsync: jest.fn(async (k: string) => mockStore.get(k) ?? null),
  setItemAsync: jest.fn(async (k: string, v: string) => void mockStore.set(k, v)),
  deleteItemAsync: jest.fn(async (k: string) => void mockStore.delete(k)),
}));

import {
  createSupabaseClientFor,
  isSupabaseConfigured,
  secureStoreAdapter,
  supabase,
} from '../../src/platform/supabase';

describe('platform/supabase', () => {
  test('is null and unconfigured without env vars', () => {
    expect(process.env.EXPO_PUBLIC_SUPABASE_URL).toBeUndefined();
    expect(supabase).toBeNull();
    expect(isSupabaseConfigured).toBe(false);
  });

  test('createSupabaseClientFor builds a client without network calls', async () => {
    const fetchSpy = jest.spyOn(globalThis, 'fetch' as any).mockImplementation(() => {
      throw new Error('no network in tests');
    });
    const client = createSupabaseClientFor('https://example.supabase.co', 'anon-key');
    expect(typeof client.from).toBe('function');
    await client.auth.stopAutoRefresh();
    expect(fetchSpy).not.toHaveBeenCalled();
    fetchSpy.mockRestore();
  });

  test('secure store adapter round-trips values larger than one SecureStore entry', async () => {
    mockStore.clear();
    const big = 'x'.repeat(5000);
    await secureStoreAdapter.setItem('sb-auth-token', big);
    expect(await secureStoreAdapter.getItem('sb-auth-token')).toBe(big);
    expect([...mockStore.values()].every((v) => v.length <= 1000)).toBe(true);
    await secureStoreAdapter.setItem('sb-auth-token', 'small');
    expect(await secureStoreAdapter.getItem('sb-auth-token')).toBe('small');
    expect(mockStore.size).toBe(2); // stale chunks removed
    await secureStoreAdapter.removeItem('sb-auth-token');
    expect(await secureStoreAdapter.getItem('sb-auth-token')).toBeNull();
    expect(mockStore.size).toBe(0);
  });
});
