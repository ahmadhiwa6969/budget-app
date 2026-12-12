// The test-only fake-repo switch (src/features/fakeRepo.ts) and the unconfigured web path. Each case
// loads the app in an isolated module registry (jest.isolateModulesAsync) with Platform.OS and EXPO_PUBLIC_FAKE_REPO set first.

const mockSupabase = { current: null as any };
jest.mock('../../src/platform/supabase', () => ({
  get supabase() {
    return mockSupabase.current;
  },
  get isSupabaseConfigured() {
    return mockSupabase.current != null;
  },
}));
jest.mock('../../src/platform/fx', () => ({ fetchLiveRates: jest.fn(async () => ({})) }));

const FLAG = 'EXPO_PUBLIC_FAKE_REPO';

/**
 * Runs `fn` with a fresh module registry where react-native reports `os`. expo-router's own
 * modules are loaded first, as native, because its web code needs a browser `window.location`.
 */
async function isolated<R>(os: 'web' | 'ios', flag: string | undefined, fn: (testing: any) => Promise<R>): Promise<R> {
  const saved = process.env[FLAG];
  if (flag === undefined) delete process.env[FLAG];
  else process.env[FLAG] = flag;
  let out!: R;
  let testing: any;
  // The isolated testing library must not register hooks inside a test: clean up by hand.
  process.env.RNTL_SKIP_AUTO_CLEANUP = 'true';
  (globalThis as any).IS_REACT_ACT_ENVIRONMENT = true;
  try {
    // Async: lazy requires made while rendering must resolve in the same isolated registry.
    await jest.isolateModulesAsync(async () => {
      testing = require('expo-router/testing-library');
      require('react-native').Platform.OS = os;
      out = await fn(testing);
      await testing.cleanup();
    });
    return out;
  } finally {
    delete process.env.RNTL_SKIP_AUTO_CLEANUP;
    if (saved === undefined) delete process.env[FLAG];
    else process.env[FLAG] = saved;
  }
}

/** The real app routes, required from the current (isolated) registry. */
const routes = () => ({
  _layout: require('../../app/_layout').default,
  index: require('../../app/index').default,
  '(auth)/sign-in': require('../../app/(auth)/sign-in').default,
  '(auth)/sign-up': require('../../app/(auth)/sign-up').default,
  'onboarding/index': require('../../app/onboarding/index').default,
  add: require('../../app/add').default,
  '(tabs)/_layout': require('../../app/(tabs)/_layout').default,
  '(tabs)/plan': require('../../app/(tabs)/plan').default,
  '(tabs)/accounts/_layout': require('../../app/(tabs)/accounts/_layout').default,
  '(tabs)/accounts/index': require('../../app/(tabs)/accounts/index').default,
  '(tabs)/accounts/[id]': require('../../app/(tabs)/accounts/[id]').default,
  '(tabs)/reports': require('../../app/(tabs)/reports').default,
  '(tabs)/more': require('../../app/(tabs)/more').default,
});

/** A Supabase client whose every call is recorded (and must not happen in the fake build). */
function spyClient() {
  const calls: string[] = [];
  const spy = (name: string) =>
    jest.fn(() => {
      calls.push(name);
      throw new Error(`unexpected Supabase call: ${name}`);
    });
  return {
    calls,
    client: { auth: { onAuthStateChange: spy('auth.onAuthStateChange'), signOut: spy('auth.signOut') }, from: spy('from'), rpc: spy('rpc') },
  };
}

afterEach(() => {
  mockSupabase.current = null;
});

describe('fake repository switch', () => {
  test('is off by default, also on web', async () => {
    expect(await isolated('ios', undefined, async () => require('../../src/features/fakeRepo').FAKE_REPO)).toBe(false);
    expect(await isolated('web', undefined, async () => require('../../src/features/fakeRepo').FAKE_REPO)).toBe(false);
    expect(await isolated('web', '0', async () => require('../../src/features/fakeRepo').FAKE_REPO)).toBe(false);
    // Native builds ignore it.
    expect(await isolated('ios', '1', async () => require('../../src/features/fakeRepo').FAKE_REPO)).toBe(false);
  });

  test('on web with the flag: local-only session on the memory repo, no Supabase, banner shown', async () => {
    const { calls, client } = spyClient();
    mockSupabase.current = client; // configured, yet must not be used
    await isolated('web', '1', async ({ renderRouter, waitFor }) => {
      const memory = require('../../src/data/memoryRepository');
      const create = jest.spyOn(memory, 'createMemoryRepository');
      const view = await renderRouter(routes(), { initialUrl: '/' });
      await waitFor(() => expect(view.getPathname()).toBe('/onboarding'));
      expect(view.getByText('Test build — data is not saved')).toBeTruthy();
      expect(view.getByTestId('test-build-banner')).toBeTruthy();
      expect(create).toHaveBeenCalledWith('fake-budget');
      expect(calls).toEqual([]);
    });
  });

  test('on web without the flag or Supabase: sign-in says Not connected, no banner', async () => {
    await isolated('web', undefined, async ({ renderRouter, waitFor }) => {
      const view = await renderRouter(routes(), { initialUrl: '/' });
      await waitFor(() => expect(view.getPathname()).toBe('/sign-in'));
      expect(view.getByText('Not connected — configure Supabase')).toBeTruthy();
      expect(view.queryByTestId('test-build-banner')).toBeNull();
    });
  });
});
