# Sourced by the protected signing step after Gradle has exited.
set +x
set -euo pipefail
umask 077
export -n KEYSTORE_BASE64 KEYSTORE_PASSWORD KEY_ALIAS KEY_PASSWORD
: "${RUNNER_TEMP:?}" "${KEYSTORE_BASE64:?}" "${KEYSTORE_PASSWORD:?}" "${KEY_ALIAS:?}" "${KEY_PASSWORD:?}"
dir="$RUNNER_TEMP/gp-android-signing"
mkdir -m 700 "$dir"
KEYSTORE_PATH="$dir/release.jks"
trap 'rm -f "$dir/release.jks" "$dir"/general-project-*.apk; rmdir "$dir"' EXIT
printf '%s' "$KEYSTORE_BASE64" | base64 --decode > "$KEYSTORE_PATH"
unset KEYSTORE_BASE64
test -s "$KEYSTORE_PATH"
chmod 600 "$KEYSTORE_PATH"
source mobile/sign-apk.sh
[[ -s "$unsigned" && ! -L "$unsigned" ]] || exit 1
if ! printf '%s\n%s\n' "$KEYSTORE_PASSWORD" "$KEY_PASSWORD" |
    "${signer[@]}" --ks-pass stdin --key-pass stdin "$unsigned" >/dev/null 2>&1; then
  echo "APK signing failed. Check signing inputs privately." >&2
  exit 1
fi
unset KEYSTORE_PASSWORD KEY_PASSWORD KEY_ALIAS
rm -f "$KEYSTORE_PATH"
python3 -I infrastructure/mobile_release.py --accept-apk "$dir"
