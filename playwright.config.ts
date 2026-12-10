import { defineConfig } from '@playwright/test';

// Web smoke test (tests/e2e). The webServer exports the web build with the test-only fake
// repository (EXPO_PUBLIC_FAKE_REPO=1, see src/features/fakeRepo.ts) into dist-e2e — never into
// dist — and serves it statically. Run: npx playwright test --trace off
const PORT = 8099;

export default defineConfig({
  testDir: 'tests/e2e',
  timeout: 60_000,
  expect: { timeout: 15_000 },
  retries: 0,
  workers: 1,
  reporter: [['list']],
  use: {
    baseURL: `http://127.0.0.1:${PORT}`,
    trace: 'off',
  },
  projects: [
    { name: 'phone-390', use: { browserName: 'chromium', viewport: { width: 390, height: 844 } } },
    { name: 'desktop-1280', use: { browserName: 'chromium', viewport: { width: 1280, height: 800 } } },
  ],
  webServer: {
    command:
      `EXPO_PUBLIC_FAKE_REPO=1 EXPO_PUBLIC_SUPABASE_URL= EXPO_PUBLIC_SUPABASE_ANON_KEY= ` +
      `EXPO_OFFLINE=1 npx expo export --platform web --output-dir dist-e2e --clear && node tests/e2e/serve.mjs dist-e2e ${PORT}`,
    url: `http://127.0.0.1:${PORT}`,
    timeout: 300_000,
    reuseExistingServer: false,
  },
});
