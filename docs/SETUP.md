# Setup notes

## Web build and deploy

- Production web builds and deploys (including CI) must run `npm run build:web`, not a bare
  `expo export`. It fails if `EXPO_PUBLIC_FAKE_REPO` is set in the environment or an `.env` file.
- The web build needs `EXPO_PUBLIC_SUPABASE_URL` and `EXPO_PUBLIC_SUPABASE_ANON_KEY`; without them
  it shows "Not connected — configure Supabase".
- `EXPO_PUBLIC_FAKE_REPO=1` is test-only (see `src/features/fakeRepo.ts`): the Playwright smoke test
  (`npx playwright test --trace off`) sets it for its own export into `dist-e2e/`. Such a build keeps
  data in memory only and shows a "Test build — data is not saved" banner on every screen.
