# Setup guide

This file has two parts: a step-by-step go-live guide for you (the owner), then technical notes
for builds. Never paste a token or password into the chat. Claude will open a secure form for it.

## Go-live guide

### 1. Create free accounts

You need three accounts. All are free.

1. **GitHub** (stores the code and hosts the web version): https://github.com/signup
2. **Supabase** (the cloud database that syncs your data): https://supabase.com. Sign up, choose the **Free** plan.
3. **Expo** (builds the Android app file): https://expo.dev/signup

### 2. Create the Supabase project

1. In Supabase, click **New project**. Name it `budget`. Pick a strong database password and save it in your password manager.
2. Region: choose the one closest to Iraq, for example **Frankfurt (eu-central-1)**. Plan: **Free**.
3. Wait a couple of minutes until the project is ready.
4. Open **Project Settings → API**. Copy two values:
   - **Project URL**
   - **anon public key**

   Both are safe to share. The app ships them inside itself. Your data is protected by login rules in the database.
5. Create a personal access token: click your avatar → **Account → Access Tokens → Generate new token**.
   Give it to Claude **only** through the secure credential form. Never paste it in chat.

### 3. Sign-in settings (Supabase)

Open **Authentication** in your project.

1. **Providers → Email**: turn it on.
2. **Providers → Google**: turn it on. It needs a Google "OAuth client":
   1. Go to https://console.cloud.google.com and create a project.
   2. Open **APIs & Services → OAuth consent screen** and fill in the app name and your email.
   3. Open **Credentials → Create credentials → OAuth client ID**, type **Web application**.
   4. Under "Authorized redirect URIs" paste the callback URL that Supabase shows on the Google provider page.
   5. Copy the **Client ID** and **Client secret** into the Supabase Google provider page and save.
3. **URL Configuration → Site URL**: set it to `https://<github-user>.github.io/budget-app/`
   (replace `<github-user>` with your GitHub username). Supabase's default, `http://localhost:3000`,
   would send sign-up confirmation emails and any unlisted redirect to a page that does not exist.
4. **URL Configuration → Redirect URLs**: add both of these.
   - `budgetapp://auth`
   - `https://<github-user>.github.io/budget-app/` (the same Pages URL, with the trailing slash)

### 4. Expo access token

In Expo: **Account settings → Access tokens → Create token**. Give it to Claude only through the secure credential form.

### 5. What Claude will do next

With your two tokens, Claude will:

1. Apply the database schema to your Supabase project.
2. Save the Supabase URL and anon key as EAS environment variables (`eas env:create`). They are not stored in any file.
3. Build the Android app file (APK) with `eas build -p android --profile preview`.
4. Download the keystore and, with your approval, back it up to your Google Drive.
5. Push the code to your GitHub repository.
6. Turn on the web version: in the repository go to **Settings → Pages → Source: GitHub Actions**.
7. Set two repository variables (**Settings → Secrets and variables → Actions → Variables**):
   `EXPO_PUBLIC_SUPABASE_URL` and `EXPO_PUBLIC_SUPABASE_ANON_KEY`. They are variables, not secrets,
   because the anon key is public by design.

### 6. Install the app on your Android phone

1. Open the download link Claude gives you on the phone and download the `.apk` file.
2. Tap the file. Android asks to allow installs from this source (your browser or file manager). Allow it.
3. Google Play Protect may warn that the app is unknown. This is normal for apps not from the Play Store, because this one is built privately for you. Choose **Install anyway**.
4. Open **Budget**, sign in with email or Google, and follow the first-run setup.

### 7. Add the widgets

1. Open Budget once and sign in, so the widgets have data.
2. Long-press an empty spot on the home screen, tap **Widgets**, and find **Budget**.
3. Drag **Quick add** (add an expense, income, transfer or loan without opening the app) or **Balance** (one account's balance, or Ready to Assign) onto the home screen. For Balance, pick what to show when asked.
4. To hide amounts on the home screen, turn off **Show amounts on widgets** under **More → Security**. Widgets then show `•••••`.

### 8. The keystore (important)

The keystore is a small file that proves updates really come from you. Android only accepts an
update if it is signed with the same keystore as the installed app. If you lose it, you cannot
update the app; you would have to uninstall and reinstall. The backup lives in your Google Drive
(Claude will tell you the folder name). Do not delete it.

### 9. Troubleshooting

- **"Not connected — configure Supabase"**: the build was made without the Supabase URL and anon key. Ask Claude to check the EAS variables (app) or the repository variables (web) and rebuild.
- **Changes do not appear on the other device**: check the internet. The app works offline and syncs when it is back online. Open the app on both devices and wait a minute.
- **Lost or broken phone**: install the APK on the new phone and sign in. Your data comes back from the cloud.

---

## Technical notes

### Web build and deploy

- Production web builds and deploys (including CI) must run `npm run build:web`, not a bare
  `expo export`. It fails if `EXPO_PUBLIC_FAKE_REPO` is set in the environment or an `.env` file.
- The web build needs `EXPO_PUBLIC_SUPABASE_URL` and `EXPO_PUBLIC_SUPABASE_ANON_KEY`; without them
  it shows "Not connected — configure Supabase".
- `EXPO_PUBLIC_FAKE_REPO=1` is test-only (see `src/features/fakeRepo.ts`): the Playwright smoke test
  (`npx playwright test --trace off`) sets it for its own export into `dist-e2e/`. Such a build keeps
  data in memory only and shows a "Test build — data is not saved" banner on every screen.

### Release config

- `app.config.ts` is the app config. `EXPO_BASE_URL` (e.g. `/budget-app`) sets the web base path
  for GitHub project pages; unset means `/`. `EAS_PROJECT_ID` fills `extra.eas.projectId` when set.
- `eas.json`: `preview` builds an APK, `production` an app bundle. Supabase values are EAS environment
  variables, created with `eas env:create --environment preview --name EXPO_PUBLIC_SUPABASE_URL --visibility plaintext`
  (and the same for `EXPO_PUBLIC_SUPABASE_ANON_KEY`), not written in the file.
- `.github/workflows/pages.yml` tests, type-checks, builds with `npm run build:web` and deploys to Pages on push to `main`.
