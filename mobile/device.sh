#!/usr/bin/env bash
set -euo pipefail
cd "$(dirname "$0")"
source env.sh
mkdir -p "$GP_TOOLS/evidence" "$ANDROID_AVD_HOME"
device() { adb -s "$ANDROID_SERIAL" "$@"; }
guard() {
  [[ $(device emu avd name | head -1 | tr -d '\r') == "$GP_AVD" &&
     $(device shell getprop ro.build.version.sdk) == 36 ]] || { echo "Dedicated API 36 emulator required" >&2; exit 1; }
}
case "$1" in
  create)
    if [[ ! -f "$ANDROID_AVD_HOME/$GP_AVD.ini" ]]; then
      echo no | avdmanager create avd -n "$GP_AVD" -k 'system-images;android-36;default;arm64-v8a' -d pixel_6
    fi ;;
  start)
    if device get-state 2>/dev/null | grep -q device; then guard; exit; fi
    adb start-server
    nohup emulator "@$GP_AVD" -port 5584 -read-only -no-snapshot -no-audio -no-boot-anim -gpu swiftshader -memory 2048 -cores 2 "${@:2}" </dev/null >"$GP_TOOLS/emulator.log" 2>&1 &
    echo $! > "$GP_TOOLS/emulator.pid" ;;
  wait)
    for i in {1..180}; do
      if [[ $(device shell getprop sys.boot_completed 2>/dev/null) == 1 ]]; then
        guard </dev/null
        device shell input keyevent KEYCODE_WAKEUP
        device shell wm dismiss-keyguard
        exit
      fi
      sleep 1
    done
    echo 'Boot timeout' >&2; exit 1 ;;
  *)
    guard </dev/null
    case "$1" in
      install) device install -r "$2" ;;
      launch) device shell am start -W -n "$GP_PACKAGE/.MainActivity" ;;
      stop) device shell am force-stop "$GP_PACKAGE" ;;
      screenshot) device exec-out screencap -p > "$GP_TOOLS/evidence/${2:-screen}.png" ;;
      logs) device logcat -d -s GPTest:I > "$GP_TOOLS/evidence/android.log" ;;
      shutdown) device emu kill ;;
      mcp) exec env -i HOME="$ANDROID_USER_HOME" GP_TOOLS="$GP_TOOLS" PATH="$PATH" ANDROID_HOME="$ANDROID_HOME" ANDROID_SERIAL="$ANDROID_SERIAL" MOBILEMCP_LEGACY_ROBOT=1 MOBILEMCP_DISABLE_TELEMETRY=1 DO_NOT_TRACK=1 node mcp.cjs ;;
      *) exit 2 ;;
    esac ;;
esac
