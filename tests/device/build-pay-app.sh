#!/usr/bin/env bash
# Builds the small app that stands for a payment app (pay-app/) into $1, with nothing but Android's own tools.
set -euo pipefail
out="$(realpath -m "$1")"
cd "$(dirname "$0")/pay-app"
tools="$(ls -d "$ANDROID_HOME"/build-tools/3[4-9].* | sort -V | tail -1)"
platform="$(ls -d "$ANDROID_HOME"/platforms/android-3[4-9]*/android.jar | sort -V | tail -1)"
work="$(mktemp -d)"

"$tools/aapt2" link -o "$work/pay.apk" --manifest AndroidManifest.xml -I "$platform" --min-sdk-version 26 --target-sdk-version 35 --version-code 1 --version-name 1
javac -nowarn --release 11 -classpath "$platform" -d "$work/classes" ./*.java
"$tools/d8" --release --min-api 26 --lib "$platform" --output "$work" "$work"/classes/app/budget/testpay/*.class
(cd "$work" && zip -q pay.apk classes.dex)
"$tools/zipalign" 4 "$work/pay.apk" "$out"
keytool -genkeypair -keystore "$work/key" -storepass throwaway -alias key -keyalg RSA -validity 30 -dname CN=test 2>/dev/null
"$tools/apksigner" sign --ks "$work/key" --ks-pass pass:throwaway "$out"
