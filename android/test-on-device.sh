#!/usr/bin/env bash
# Installs the built app and its tests on the connected device, and collects screenshots.
set -uo pipefail
out=app/build/outputs/apk
adb install -r "$out/release/app-release.apk" && adb install -r "$out/androidTest/release/app-release-androidTest.apk" || exit 1
# A slow machine makes system apps complain, and their pop-ups would cover the app.
adb shell settings put global hide_error_dialogs 1
adb shell am broadcast -a android.intent.action.CLOSE_SYSTEM_DIALOGS > /dev/null
adb logcat -c
# shellcheck disable=SC2086
adb shell am instrument -w ${FORGE:+-e forge $FORGE} local.neobrowser.test/androidx.test.runner.AndroidJUnitRunner | tee result.txt
mkdir -p screenshots
grep -q '^OK (' result.txt || adb exec-out screencap -p > screenshots/at-failure.png
for shot in $(adb shell ls /sdcard/ | tr -d '\r' | grep '^neo-'); do adb pull "/sdcard/$shot" "screenshots/${shot#neo-}"; done
if ! grep -q '^OK (' result.txt; then
  adb logcat -d -t 400 '*:W' chromium:I | tail -200
  exit 1
fi
