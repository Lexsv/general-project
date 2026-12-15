#!/usr/bin/env bash
set -euo pipefail
cd "$(dirname "$0")/.."
source mobile/env.sh
export PATH="$ANDROID_HOME/build-tools/37.0.0:$PATH"
mkdir -p .release
rm -f .release/verified.json .release/mobile.json .release/candidate.json
(cd mobile/android && ./gradlew --no-daemon testDebugUnitTest lint assembleDebug assembleRelease)
unsigned=mobile/android/app/build/outputs/apk/release/app-release-unsigned.apk
apk=".release/general-project-$(cat mobile/VERSION).apk"
if [[ -n ${ANDROID_RELEASE_CERT_SHA256:-} ]]; then
  # Owner signs interactively with apksigner in a separate terminal.
  echo "Sign $unsigned to $apk now, then press Return."
  read -r
else
  # Generate a disposable signing identity, never an owner key or debug signature.
  keydir=$(mktemp -d)
  trap 'rm -f "$keydir/fixture.jks"; rmdir "$keydir"' EXIT
  export FIXTURE_PASS=$(openssl rand -hex 24)
  keytool -genkeypair -alias fixture -keyalg RSA -keysize 2048 -validity 2 \
    -dname CN=DisposableQA -keystore "$keydir/fixture.jks" -storepass:env FIXTURE_PASS
  apksigner sign --v1-signing-enabled false --ks "$keydir/fixture.jks" --ks-pass env:FIXTURE_PASS --out "$apk" "$unsigned"
  unset FIXTURE_PASS
fi
apksigner verify --verbose "$apk"
shasum -a 256 "$apk"
