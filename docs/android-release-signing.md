# Android release signing

The application ID is `io.github.lexsv.generalproject`. Gradle reads the root `VERSION`, verifies the `mobile/VERSION` mirror and loads
`mobile/VERSION_CODE`. Follow the [product version procedure](cd-01.md#product-version) before preparing a new release. Both workflow jobs check the tag and code against release history. This project
uses the checked-in Gradle 9.4.1 wrapper, AGP 9.2.0 with built-in Kotlin, JDK 21,
the Android 37.0 platform and Build Tools 37.0.0.

## Trust boundary

The single release identity is the owner's existing RSA signing key in a JKS.
Its public certificate SHA-256 is
`7e5d76acac995040bcd445da8c192765c41302c31b241bce18c6d18a27e4707a`.
The independent pin in `infrastructure/mobile_release.py` must match exactly.
Never change the pin to make a failing build pass.

Gradle's only release build task for this flow is `:app:prepareUnsignedApk`.
It runs without signing inputs and terminates before password entry. Direct
`:app:assembleRelease` and `:app:bundleRelease` fail with guidance. The signer
reads the unsigned intermediate and writes a separate temporary APK. The verifier
checks the signature, signer count, pinned public certificate, package metadata
and ZIP payload against the original unsigned build before copying verified bytes. The only release output is in `mobile/android/app/build/verified/`.
Never distribute anything under `outputs/apk/`. App bundles are outside this APK flow.
Debug builds use their separate test application ID and need no release key.

## GitHub configuration

The dedicated `release` environment accepts tags matching `android-v*` only. The tag
ruleset restricts creation, changes and deletion to administrators. Lexsv must approve
each signing job. Self-review is allowed for this single-owner project. Administrator
bypass of environment checks is disabled. Review the exact commit, workflow, wrapper,
build scripts, pins and dependency changes before approval. A malicious build could
read signing inputs. Keep diagnostic logging disabled.

The four environment secrets are:

| Name | Purpose |
| --- | --- |
| KEYSTORE_BASE64 | Existing JKS, encoded for transport. Base64 offers no encryption. |
| KEYSTORE_PASSWORD | JKS password |
| KEY_ALIAS | Existing release key alias |
| KEY_PASSWORD | Private key password |

Never use repository-wide secrets for this workflow. To audit names only:

```bash
gh secret list --repo Lexsv/general-project --env release --json name --jq '.[].name'
```

If a password entry is absent, the owner can enter it privately at the matching
interactive GitHub CLI prompt. Check the environment and avoid replacing existing entries.

```bash
gh secret set KEYSTORE_PASSWORD --repo Lexsv/general-project --env release
gh secret set KEY_PASSWORD --repo Lexsv/general-project --env release
```

The workflow starts on an authorized Android tag push or manually on that same tag.
It requires the protected tag's version to exactly match the mobile version and its
commit to belong to main history. After the workflow has been reviewed and merged,
and only when the tag already exists and a run is authorized, use:

```bash
gh workflow run android-release.yml --repo Lexsv/general-project --ref "android-v$(cat mobile/VERSION)"
```

Under [CD-02](cd-02.md), candidate CI runs the credential-free build and tests.
CI retains the signed debug testbed separately for API 36 acceptance. It never enters the release signer.
The tag workflow’s `resolve` job checks the approved candidate, original workflow run,
immutable artifact ID and unsigned APK checksum. It cannot compile a replacement.
Missing or expired evidence stops signing. A new build requires a new reviewed attempt.
This cross-run change awaits hosted verification.

The signing job runs on a fresh GitHub-hosted runner with no Gradle or shared cache.
Both jobs check out the exact triggering SHA. Signing rechecks HEAD, main ancestry,
tag/version agreement and tracked files before loading credentials. Reviewers must
confirm that the protected tag points to the approved commit before allowing the job.
The pinned download action verifies the archive digest in runner temporary storage.
The verifier reads only the two fixed names without extracting arbitrary paths.
It rejects symlinks, extra entries, oversized payloads (128 MiB limit), inconsistent
digests and existing destinations. A compromised build can supply a malicious APK
and its matching checksum. Integrity verification cannot prove source equivalence.

A later shell step receives the four GitHub secrets. It removes their export flags
before spawning any command, decodes the JKS into a mode 0700 runner directory
with mode 0600, and passes the two single-line passwords to apksigner on standard
input using the shell's built-in printf. The passwords do not enter process
arguments or child environments. The shell clears them and removes the JKS before
Python verification. An exit trap and an always-run workflow step clean up residual
files. The GitHub runner and signing shell necessarily handle the secrets in memory.
Trust the approved checkout, pinned Actions, runner and Android toolchain. No script can guarantee cleanup after sudden
power loss or a forced kill. An independent verification step checks the exact APK and checksum
before uploading only those two files for up to 90 days.

**Public repository warning:** authenticated readers may download workflow artifacts.
Signing an APK here can make it available to those readers. No GitHub Release, store
publication or deployment is performed. Review the [release gate](releases.md) before
distribution. Use one verified artifact, never a second build as a substitute for the
approved bytes. This workflow does not produce the local full-stack verification receipt.

## Local builds

From the project root, after the [CLI environment](../mobile/README.md) is installed:

```bash
export PATH="/usr/bin:$PATH"
source mobile/env.sh
(cd mobile/android && ./gradlew --no-daemon :app:testDebugUnitTest :app:lint :app:assembleDebug)
python3 tests/android_signing_test.py
```

Run the following from a private terminal. Use the actual absolute path of the
owner's existing JKS outside the checkout. Never export passwords locally.
Start with a trusted, reviewed checkout. Before Gradle runs, the local helper
removes inherited signing credentials, parses the signing function, loads the signer
arguments and Python verifier in memory, and hashes the scripts, versions and SDK
tools. It rechecks those hashes before the SDK prompt and aborts on changes.
It runs Python in isolated mode. No signing code is sourced after Gradle.
This guards against on-disk substitution during the build. It cannot sandbox a
malicious same-user process, compromised terminal, already modified checkout,
or a race against the SDK binary. Use separate trusted machines for hostile builds.

The helper builds first,
then invokes SDK apksigner on the interactive terminal. Only apksigner reads the
passwords. It asks for the key password if the store password does not unlock the key.
The shell does not read or store either response. The JKS is used in place.
The temporary directory holds the candidate APK only. Use a trusted private
terminal without session recording. Do not use tracing, password arguments,
Gradle properties or checked-in environment files.

```bash
export KEYSTORE_PATH="$HOME/keystores/release.jks"
export KEY_ALIAS=release
bash mobile/sign-local.sh
```

For the complete local release gate, use a clean reviewed revision, stop the test AVD,
set the path and alias above and run the following **instead of** building a second
distribution candidate. Passwords are requested only at the Android stage.

```bash
export ANDROID_RELEASE_CERT_SHA256=7e5d76acac995040bcd445da8c192765c41302c31b241bce18c6d18a27e4707a
pnpm verify
```

## Signature compatibility

The minimum SDK is 33. Android [supports v2 from API 24](https://source.android.com/docs/security/features/apksigning/v2)
and [v3 from API 28](https://source.android.com/docs/security/features/apksigning/v3).
The SDK signer disables v1 and selects the applicable modern scheme. Verification
requires successful apksigner verification, a single signer and exactly one matching
certificate SHA-256 digest. Use the verifier flags
`--min-sdk-version 33 --max-sdk-version 33` for an additional minimum-API check.
That check does not replace device testing.

## Verification and recovery

```bash
source mobile/env.sh
python3 infrastructure/mobile_release.py --verify-apk
(
  cd mobile/android/app/build/verified
  "$ANDROID_HOME/build-tools/37.0.0/apksigner" verify --verbose --print-certs general-project-*.apk
  shasum -a 256 -c general-project-*.apk.sha256
)
```

Check one signer, the certificate pin, application ID, version and code. The certificate
identifies the signer. The file checksum identifies the exact signed bytes. Compare the
downloaded APK checksum against the independently recorded job summary. Keep only the
current release APK in the verified directory. Archive prior verified binaries separately.

- A signing failure: check the absolute path, JKS format,
  alias and both passwords privately. There is no fallback key.
- Missing SDK tools: verify ANDROID_HOME or ANDROID_SDK_ROOT and Build Tools 37.0.0.
- A blocked job: check the tag rules, main ancestry, version, required reviewer and
  environment secret **names**. Do not widen the environment filters.
- On Apple Silicon, an Intel-only Git ahead of system Git can break GitHub CLI. Use
  `PATH="/usr/bin:$PATH" gh repo view --json nameWithOwner` for that invocation.
- Keep encrypted offline backups of the unchanged JKS in separate locations and store
  passwords separately. Test recovery privately by checking the public certificate
  fingerprint. Lost signing keys can prevent updates to existing installations.
