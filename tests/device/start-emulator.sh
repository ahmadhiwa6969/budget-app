#!/usr/bin/env bash
# Starts an Android 15 phone without a window: start-emulator.sh <width> <height> <dpi> <font scale>. All of it comes from Android's SDK.
set -euo pipefail
width=$1 height=$2 dpi=$3 font=$4
image='system-images;android-35;google_apis;x86_64'
tools="$ANDROID_HOME/cmdline-tools/latest/bin"
export ANDROID_AVD_HOME="${ANDROID_AVD_HOME:-$HOME/.android/avd}"
export PATH="$ANDROID_HOME/platform-tools:$PATH"
mkdir -p "$ANDROID_AVD_HOME"

yes | "$tools/sdkmanager" --licenses >/dev/null || true
"$tools/sdkmanager" --install emulator platform-tools "$image" | grep -v '%' || true
echo no | "$tools/avdmanager" create avd --force --name phone --package "$image"
cat >> "$ANDROID_AVD_HOME/phone.avd/config.ini" <<INI
hw.lcd.width=$width
hw.lcd.height=$height
hw.lcd.density=$dpi
hw.keyboard=no
hw.mainKeys=no
hw.ramSize=4096
vm.heapSize=512
disk.dataPartition.size=6G
hw.camera.back=emulated
hw.camera.front=none
INI

nohup "$ANDROID_HOME/emulator/emulator" -avd phone -no-window -no-audio -no-boot-anim -no-snapshot -no-metrics \
  -gpu swiftshader_indirect -camera-back emulated > "${EMULATOR_LOG:-emulator.log}" 2>&1 &

timeout 60 adb wait-for-device
timeout 300 adb shell 'while [ "$(getprop sys.boot_completed)" != 1 ]; do sleep 1; done'
# To read what the app shares. adb starts anew on the phone for it, and isn't there at once.
timeout 60 bash -c 'until [ "$(adb shell id -u)" = 0 ]; do adb root || true; adb wait-for-device; sleep 1; done'

adb shell "
  settings put global window_animation_scale 0
  settings put global transition_animation_scale 0
  settings put global animator_duration_scale 0
  settings put system font_scale $font
  settings put system screen_off_timeout 1800000
  settings put secure show_ime_with_hard_keyboard 1
  settings put secure stylus_handwriting_enabled 0
  settings put global hide_error_dialogs 0
  svc power stayon true
  cmd connectivity airplane-mode enable
"
# The first minutes after a start are busy.
timeout 300 adb shell 'am wait-for-broadcast-idle >/dev/null; while [ "$(cut -d. -f1 /proc/loadavg)" -ge 3 ]; do sleep 2; done; cat /proc/loadavg'
# Only now: while the launcher starts, this switch can leave its bar (the window "Taskbar") twice as high as what is drawn of it, until the
# launcher starts anew. The invisible half takes the presses on what an app has at its lower edge.
timeout 60 adb shell '
  cmd overlay enable-exclusive --category com.android.internal.systemui.navbar.threebutton
  until dumpsys input | grep " Taskbar, id" | grep -q "touchableRegion=\["; do sleep 1; done
'
adb shell 'getprop ro.build.version.release; wm size; wm density'
