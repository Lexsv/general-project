#!/usr/bin/env bash
set +x
set -euo pipefail
unset KEYSTORE_BASE64 KEYSTORE_PASSWORD KEY_PASSWORD
umask 077
: "${KEYSTORE_PATH:?Set the absolute path of the existing JKS}" "${KEY_ALIAS:?Set the signing alias}"
export -n KEYSTORE_PATH KEY_ALIAS
[[ -t 0 && -t 1 ]] || { echo "Use a private interactive terminal." >&2; exit 1; }
cd "$(dirname "$0")/.."
export PATH="/usr/bin:$PATH"
source mobile/env.sh

# Parse the entire function and load trusted code before starting any build.
sign_local() {
  local verifier before tools
  local -a tasks inputs
  dir=$(mktemp -d)
  trap 'rm -f "$dir"/general-project-*.apk; rmdir "$dir"' EXIT
  source mobile/sign-apk.sh
  tools="$ANDROID_HOME/build-tools/37.0.0"
  inputs=(mobile/sign-local.sh mobile/sign-apk.sh mobile/env.sh mobile/VERSION
          mobile/VERSION_CODE infrastructure/mobile_release.py
          "$tools/apksigner" "$tools/lib/apksigner.jar" "$tools/aapt")
  before=$(/usr/bin/shasum -a 256 "${inputs[@]}")
  verifier=$(<infrastructure/mobile_release.py)
  tasks=(:app:prepareUnsignedApk)
  if [[ ${1:-} == --test ]]; then
    tasks+=(:app:testDebugUnitTest :app:lint :app:assembleDebug)
  fi
  (
    cd mobile/android
    ./gradlew --no-daemon --no-configuration-cache --no-build-cache "${tasks[@]}"
  )
  [[ "$before" == "$(/usr/bin/shasum -a 256 "${inputs[@]}")" ]] || {
    echo "Signing inputs changed during build. Refusing to sign." >&2
    exit 1
  }
  [[ -s "$unsigned" && ! -L "$unsigned" ]] || exit 1
  /usr/bin/python3 -I - "$KEYSTORE_PATH" <<'PY'
from pathlib import Path
import sys
store = Path(sys.argv[1])
if not store.is_absolute() or not store.is_file() or Path.cwd() in store.resolve().parents:
    sys.exit("Use an existing absolute JKS path outside the checkout.")
PY
  "${signer[@]}" "$unsigned"
  /usr/bin/python3 -I -c "$verifier" --accept-apk "$dir"
  /usr/bin/python3 -I -c "$verifier" --verify-apk
  exit 0
}
sign_local "$@"
