# Shared arguments for the local and CI signers. No passwords in this array.
version=$(cat mobile/VERSION)
[[ "$version" =~ ^[0-9]+\.[0-9]+\.[0-9]+$ ]] || exit 1
unsigned=mobile/android/app/build/outputs/apk/release/app-release-unsigned.apk
signer=(
  "${ANDROID_HOME:?}/build-tools/37.0.0/apksigner" sign
  --v1-signing-enabled false --v4-signing-enabled false --ks-type JKS
  --ks "$KEYSTORE_PATH" --ks-key-alias "$KEY_ALIAS"
  --out "$dir/general-project-$version.apk"
)
