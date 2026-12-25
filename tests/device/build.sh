#!/usr/bin/env bash
# Builds the test APK into $1: the app as it is, in release mode, for the emulator's processor only, under another application id, and
# without Supabase settings, so that it is local-only. It is signed with the debug key of Expo's template, which everybody has.
set -euo pipefail
out="$(realpath -m "$1")"
cd "$(dirname "$0")/../.."

if env | grep -q '^EXPO_PUBLIC_\|^EXPO_TOKEN='; then echo "The test build must not get any settings of the real app." >&2; exit 1; fi

export CI=1 NODE_ENV=production BUDGET_CAPTURE=1 # payment capture as in the owner's APK
python3 tests/device/faults.py
npx expo prebuild --platform android --no-install
sed -i "s/applicationId 'app.budget.personal'/applicationId 'app.budget.personal.devicetest'/" android/app/build.gradle
grep -q "applicationId 'app.budget.personal.devicetest'" android/app/build.gradle
sed -i '0,/<uses-permission /s//<uses-permission android:name="android.permission.READ_MEDIA_IMAGES"\/><uses-permission /' android/app/src/main/AndroidManifest.xml
grep -q READ_MEDIA_IMAGES android/app/src/main/AndroidManifest.xml
(cd android && ./gradlew :app:assembleRelease -PreactNativeArchitectures=x86_64 --build-cache --console=plain)
mkdir -p "$(dirname "$out")"
cp android/app/build/outputs/apk/release/app-release.apk "$out"

# In the program itself: nothing of the live project.
if unzip -p "$out" assets/index.android.bundle | grep -aqE '[a-z]{20}\.supabase\.co|eyJhbGciOi'; then
  echo "The test build names a Supabase project." >&2
  rm "$out"
  exit 1
fi
