import { Platform } from 'react-native';

/**
 * TEST-ONLY switch for the web smoke test (tests/e2e, playwright.config.ts).
 *
 * `EXPO_PUBLIC_FAKE_REPO=1` at web *build* time (it is inlined by `expo export`) makes the session
 * local-only (user `local`, budget FAKE_BUDGET_ID, no Supabase) and the data layer an in-memory
 * repository (src/data/memoryRepository.ts) that is empty on every page load.
 *
 * This is the only place the variable is read. Never set it in app.json, eas.json or an .env file:
 * only the Playwright webServer command sets it, and it exports into dist-e2e, not dist. It has no
 * effect outside web builds. Guards: production builds go through `npm run build:web`, which refuses
 * to build with it set (scripts/build-web.mjs), and such a build shows TestBuildBanner on every screen.
 */
export const FAKE_REPO = Platform.OS === 'web' && process.env.EXPO_PUBLIC_FAKE_REPO === '1';

export const FAKE_BUDGET_ID = 'fake-budget';
