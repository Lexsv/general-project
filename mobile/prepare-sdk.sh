#!/usr/bin/env bash
# GitHub-hosted runners need not expose the SDK command-line tools on PATH.
set -euo pipefail
for root in "${ANDROID_HOME:-}" "${ANDROID_SDK_ROOT:-}"; do
  [[ "$root" == /* && -d "$root/cmdline-tools" ]] || continue
  for manager in "$root"/cmdline-tools/{latest,[0-9]*}/bin/sdkmanager; do
    [[ -f "$manager" && -x "$manager" ]] || continue
    export ANDROID_HOME="$root" ANDROID_SDK_ROOT="$root"
    echo "Using Android SDK ${manager#"$root"/}"
    "$manager" --sdk_root="$root" "$@"
    for tool in apksigner aapt; do
      if [[ ! -x "$root/build-tools/37.0.0/$tool" ]]; then
        echo "::error::Missing executable $tool after installing Build Tools 37.0.0" >&2
        exit 1
      fi
    done
    printf 'ANDROID_HOME=%s\nANDROID_SDK_ROOT=%s\n' "$root" "$root" >> "${GITHUB_ENV:?Missing Actions environment file}"
    exit 0
  done
done
echo '::error::No executable sdkmanager under ANDROID_HOME or ANDROID_SDK_ROOT. Check cmdline-tools/{latest,<version>}/bin and runner SDK installation.' >&2
exit 1
