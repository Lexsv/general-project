#!/usr/bin/env bash
set -euo pipefail
unset KEYSTORE_PASSWORD KEY_PASSWORD KEYSTORE_BASE64
cd "$(dirname "$0")/.."
source mobile/env.sh
umask 077
mkdir -p .release
rm -f .release/verified.json .release/mobile.json .release/candidate.json
bash mobile/sign-local.sh --test
name="general-project-$(cat mobile/VERSION).apk"
cp "mobile/android/app/build/verified/$name" .release/
cp "mobile/android/app/build/verified/$name.sha256" .release/
