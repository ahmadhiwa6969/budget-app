import type { ExpoConfig } from 'expo/config';

// Single source of app config (replaces app.json). No secrets here: the Supabase URL and
// anon key reach builds only through EXPO_PUBLIC_* environment variables.
const baseUrl = process.env.EXPO_BASE_URL; // web only, e.g. "/budget-app" for GitHub project pages
const projectId = process.env.EAS_PROJECT_ID ?? '08c691b2-3a9b-4e1e-a514-eb09f706abc5'; // EAS project (not a secret)

// Payment capture is asked for per build: Play Protect may block an APK that has a notification listener.
const withCapture = process.env.BUDGET_CAPTURE === '1';

const config: ExpoConfig = {
  name: 'Budget',
  slug: 'budget-app',
  version: '1.0.0',
  orientation: 'portrait',
  icon: './assets/images/icon.png',
  scheme: 'budgetapp',
  userInterfaceStyle: 'automatic',
  android: {
    package: 'app.budget.personal',
    // The cloud is the backup. A restored device DB would come back without the SecureStore keys it needs.
    allowBackup: false,
    versionCode: 1,
    adaptiveIcon: {
      backgroundColor: '#1F7A4D',
      foregroundImage: './assets/images/android-icon-foreground.png',
      backgroundImage: './assets/images/android-icon-background.png',
      monochromeImage: './assets/images/android-icon-monochrome.png',
    },
    predictiveBackGestureEnabled: false,
    // Android 13+: bill reminders (expo-notifications) need the runtime notification permission.
    permissions: ['android.permission.POST_NOTIFICATIONS'],
    // Up to Android 12 this is access to all photos. Packages declare it; the photo and file pickers do without. (WRITE_EXTERNAL_STORAGE
    // stays: the camera asks for it up to Android 9.) SYSTEM_ALERT_WINDOW, drawing over other apps, comes with Expo's template for its
    // developer tools; debug builds have it in a manifest of their own.
    blockedPermissions: ['android.permission.READ_EXTERNAL_STORAGE', 'android.permission.SYSTEM_ALERT_WINDOW'],
  },
  web: { output: 'single', favicon: './assets/images/favicon.png' },
  plugins: [
    'expo-router',
    [
      'expo-splash-screen',
      {
        backgroundColor: '#F6F5F1',
        image: './assets/images/splash-icon.png',
        imageWidth: 76,
        // The app's own choice is unknown before JS runs, so the splash follows the phone.
        dark: { backgroundColor: '#111214', image: './assets/images/splash-icon.png' },
      },
    ],
    './modules/budget-widgets/plugin/withBudgetWidgets',
    ...(withCapture ? ['./modules/notification-capture/plugin/withNotificationCapture'] : []),
    // Listed for this alone: a package that is installed adds the microphone by itself. The camera is in its own manifest.
    ['expo-image-picker', { microphonePermission: false, photosPermission: false }],
    ['expo-notifications', { icon: './assets/images/android-icon-monochrome.png', defaultChannel: 'bills' }],
  ],
  experiments: { typedRoutes: true, ...(baseUrl ? { baseUrl } : {}) },
  ...(projectId ? { extra: { eas: { projectId } } } : {}),
};

export default config;
