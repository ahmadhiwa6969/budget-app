// Production web build: `npm run build:web` (deploys must use this, not a bare `expo export`).
// Refuses to build when the test-only fake repository flag is set (src/features/fakeRepo.ts),
// whether in the environment or in an .env file that Expo would load.
import { spawnSync } from 'node:child_process';
import { readdirSync, readFileSync } from 'node:fs';

const FLAG = 'EXPO_PUBLIC_FAKE_REPO';
const fail = (where) => {
  console.error(`build:web: ${FLAG} is set (${where}). It is for the Playwright smoke test only; unset it.`);
  process.exit(1);
};

if (process.env[FLAG] !== undefined) fail('environment');
for (const f of readdirSync('.').filter((n) => n.startsWith('.env')))
  if (new RegExp(`^\\s*(export\\s+)?${FLAG}\\s*=`, 'm').test(readFileSync(f, 'utf8'))) fail(f);

const r = spawnSync('npx', ['expo', 'export', '--platform', 'web', ...process.argv.slice(2)], { stdio: 'inherit' });
process.exit(r.status ?? 1);
