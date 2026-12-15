#!/usr/bin/env bash
set -euo pipefail
unset KEYSTORE_PASSWORD KEY_PASSWORD KEYSTORE_BASE64
cd "$(dirname "$0")/.."
source mobile/env.sh
rm -f .release/mobile.json .release/verified.json .release/candidate.json
revision=$(git rev-parse HEAD)
mobile/build.sh
if adb -s "$ANDROID_SERIAL" get-state 2>/dev/null | grep -q device; then
  echo 'Stop the dedicated AVD before running the isolated gate.' >&2
  exit 1
fi
mobile/device.sh create
mobile/device.sh start -no-window
trap 'mobile/device.sh logs || true; mobile/device.sh shutdown || true' EXIT
mobile/device.sh wait
python3 infrastructure/mobile_release.py "$revision"
[[ $(git rev-parse HEAD) == "$revision" ]]
