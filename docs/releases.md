# Local verification and private deployment

**STAGE** is local. Run the development commands in the README or use Docker Compose with your private project environment. **PROD** is the single remote installation. Its Compose project, configuration and volumes are separate. Neither is a public application. Do not expose either to a shared LAN.

See [CD-01](cd-01.md) for the candidate contract and branch transition. This runbook describes the manual path. Both publication paths require the [trusted CD-02 writer and protected ledger](cd-02.md#trusted-writer-sequence). Until bootstrap is approved and verified, keep publication disabled. Never activate a candidate snapshot.

## Build once

Use a clean, trusted checkout with Docker Engine 28+ (Compose v2.24+ and Buildx), AMD64 execution or emulation, Git, Bash, curl, Python 3.9+, Node 24.12+, pnpm, Gitleaks and sufficient disk. Prepare the [isolated Android CLI](../mobile/README.md) and run `pnpm verify`. No registry write or deployment occurs. The gate uses a frozen install, typecheck, Vitest, serial Node tests with a temporary loopback Qdrant, deployment tests, actionlint, Compose validation and Gitleaks. It builds two linux/amd64 targets from `git archive HEAD`. It checks the same two image IDs in STAGE and then smoke-tests them locally using disposable data, checks versions and restart policies, replaces the containers and checks persistence. Only disposable verification volumes are removed.

Trivy reads local Docker archives without mounting the Docker socket. Review ignored `.release/web.json` and `.release/backend.json` privately. Both images must report nonempty Alpine OS package inventories. The backend must also report Node.js packages (lang-pkgs/node-pkg). Zero vulnerabilities is valid only with these inventories. Missing or malformed inventories, failed scans, identity mismatches, secrets and critical findings block publication. Review other vulnerability findings and their applicability before approving publication. Each run of the verification script invalidates the previous receipt before checking Git. After successful scans, cleanup and the final clean-source check, it atomically installs a new receipt binding HEAD, source tree, product version, unsigned APK checksum, signed Android evidence, Docker IDs, config digests and ordered uncompressed layer identities. A failed run requires another complete verification. Protect this directory like other local build evidence. It is not a cryptographic attestation. Never accept supplied receipts from external contributors. Do not run two gates concurrently in one checkout.

## Signed Android artifact

The local gate completes Docker work before starting the read-only AVD. Stop the emulator first. The mobile gate invalidates earlier publication evidence, runs Gradle lint and tests, validates the signed payload against the unsigned build, checks signature, permissions, package, versions and API levels, scans printable strings with Gitleaks and runs UI Automator. Source changes or a failure prevent a current receipt. The [Android signing guide](android-release-signing.md) describes the protected tag workflow and local owner prompts. No new test signing identity is generated. Earlier temporary candidates cannot pass the official certificate pin.

For the full local gate use the existing external JKS, set KEYSTORE_PATH, KEY_ALIAS and the independent ANDROID_RELEASE_CERT_SHA256 pin, then run pnpm verify in an interactive terminal. Enter passwords directly at the SDK signer prompts after the credential-free Gradle build completes. The standalone Actions artifact does not grant publication permission or replace the full release receipt. Use one verified binary for distribution and never substitute a rebuild.

The android manifest block records version, versionCode, package, original source, filename, sha256, certificateSha256, minApi, testedApi and a fixed GitHub Releases distribution URL. Recheck the APK locally before GHCR publication. With separate owner authorization create a draft GitHub Release for android-v<mobile version> at the recorded source for manual publication. For CD-02 use the existing protected tag at the approved merge. Attach only that verified APK. Download the draft asset separately and compare its SHA-256 and apksigner certificate with the verified receipt before owner publication. Confirm the public asset again before activating the manifest. Server deployment never builds or signs artifacts. The revised Android tag workflow consumes only [approved retained CI artifacts](cd-02.md). Hosted validation is pending. Manifest selection checks source ancestry and versions before projecting only server fields over SSH. Historical Android artifacts can be represented with their original source. Automatic artifact reuse is deferred.

Set PRIVATE_HTTPS_ORIGIN in the external Compose environment to the exact lowercase HTTPS origin without a trailing slash. Keep the loopback port private and use Tailscale Serve with owner-only application access. Forward the exact Host and Origin. Forwarded headers cannot opt in. No Funnel or public listener.

## Publish and activate (separate owner operations)

1. Select a [product version](cd-01.md#product-version) once, write the new release CHANGELOG and verify the committed source. The existing Android v0.0.1 tag reserves that version. Leave the initial draft inactive.
2. Only after approval, authenticate Docker to GHCR outside the repository using a package writer account. The [single-owner policy](cd-02-owner.md) disables manual publication. Only for the legacy manual path, use a clean, reviewed main checkout at the ledger workflow pin, with full tags and authenticated GitHub CLI access. Run `pnpm publish:images "$(cat VERSION)"` for an unused version before creating its Android tag. The writer rejects active reservations and records an exclusive claim before registry access. For an existing CI candidate use only [finalize](cd-02.md#promotion-and-cd-03-boundary). This never builds. Both repositories use `<product-version>-<source-sha>`. Existing tags must point to the same image config. The command pushes the verified images and checks the registry manifests against the BuildKit config digests from the local Trivy scans. The controller validates manifest schema and media types, descriptor sizes, SHA256 digests and layer counts. It checks the raw manifest again by digest and pulls the pinned artifact. Compression can change the registry layer digests, but the image configuration and ordered uncompressed filesystem identities must match the verified local image. Any failure stops manifest generation. On interruption, leave the claim in place for owner reconciliation. A partial push cannot activate a release.
3. Review and commit the generated manifest. Only after separate authorization, select that verified version in `releases/current.yml` in a subsequent release commit. Preserve historical manifests. The source SHA is the earlier build commit and must remain an ancestor of main. Preserve that SHA through merge. Squashing it away invalidates selection.
4. A push changing the pointer or active manifest on main runs CD. A draft or null selection cannot deploy. Manual runs on main can select an existing verified release, blank for current. A manual deployment does not move the Git pointer. For a persistent rollback, update the pointer. Check SQLite migrations and vector/index compatibility first. Take an owner-controlled offline backup before changing versions. Earlier binaries may require restoring compatible data. There is no automatic data rollback.

The YAML files use JSON syntax for standard-library parsing. A ready manifest has `status=verified`, `release`, full build commit `source`, `configVersion=1`, `platform=linux/amd64`, and `web` and `backend` objects with matching product `version`, exact GHCR repository `image` and immutable registry `digest` (sha256 plus 64 lowercase hex digits). The draft contains no invented digests. Treat main review and GHCR write access as production trust boundaries. Require review of workflow, release and controller changes. Restrict package writes to the owner. Never authorize a deployment on the strength of a status string alone.

## One-time server preparation

- Ubuntu 24.04 AMD64, supported Docker Engine and Compose, Python 3, OpenSSH with public-key access, UFW and Tailscale. Keep Docker and SSH patched. Deny inbound public traffic. Permit ordinary OpenSSH on the Tailscale interface only. Keep Tailscale SSH disabled for this port so OpenSSH forced commands apply.
- Configure tailnet default-deny grants. Allow only owner devices and the dedicated ephemeral deployment tag to the deployment host on TCP 22. Limit tag ownership to the deployment identity. Do not grant automation general network access. Bind Docker's application port to loopback only. Qdrant has no host port. Do not use Funnel, LAN publishing or a public reverse proxy.
- As administrator install the reviewed `infrastructure/release.py` and `infrastructure/compose.prod.yml` in a root-owned directory such as `/opt/general-project`. Update this pair by review before using a new configuration version. Never give the automation account permission to change them or write to their directory.
- Create a root-only `runtime.env` there with `APP_PORT` (default 8085), optional `TZ`, `OLLAMA_BASE_URL` and detector settings. Enable vectors with `COMPOSE_PROFILES=vectors` and a strong private `QDRANT_API_KEY`. Use dedicated local volumes for application state and vectors. Provision application keys via the private application. For private GHCR packages, provision read-only Docker access for the server administrator separately. Do not send application secrets through CI.
- Create a dedicated unprivileged SSH principal, no Docker group or interactive access. Use a root-managed authorized keys file and an entry of the form `restrict,command="sudo -n /usr/bin/python3 -I /opt/general-project/release.py deploy" <public-key>`. Permit only that exact command via sudoers, with env_reset, secure_path and no SETENV. Disable password login and forwarding for this account. The command accepts only a validated release document on stdin, never SSH commands, file paths or Compose overrides. Keep the owner's SSH account separate.
- For the owner only, allow local port forwarding to the server loopback application port. Use `ssh -N -L 127.0.0.1:8085:127.0.0.1:8085 <owner>@<tailnet-host>` over Tailscale and open http://127.0.0.1:8085/. This retains the loopback Host and same-origin checks. Test denial from another device before relying on isolation.

## GitHub CD and operation

Create a GitHub environment named PROD restricted to protected main. Use environment secrets `TS_CLIENT_ID`, `TS_CLIENT_SECRET` (Tailscale OAuth, only auth_keys for the required tag), `DEPLOY_KEY` (dedicated SSH key) and `DEPLOY_KNOWN_HOSTS` (exact host key verified out of band). Store `TS_DEPLOY_TAG`, `DEPLOY_HOST` (private Tailscale address) and `DEPLOY_USER` as PROD environment secrets too. Migrate any former variables before enabling deployment and remove their old values. Keep runner debug logging disabled. Tailscale uses quiet mode. SSH discards both output streams and returns the failure status with a generic message. Diagnose failures privately on the host. Give the repository's built-in token read access to linked packages. No personal registry writer belongs in Actions.

After publication, select the verified release via the workflow on main. The workflow reads both registry manifests and sends only the release document to the forced command. The host pulls by digest, checks OCI labels, runs Compose without builds, waits for health and checks both versions and PROD. Success replaces `active.json` atomically. On error inspect the job and actual versions. Containers may have changed even if the last success record has not. Fix configuration or explicitly redeploy a compatible verified version.

For first start as administrator from the installed directory with a reviewed verified manifest available locally:

```sh
python3 -I release.py deploy < /path/to/verified/manifest.yml
```

Start again or recreate after configuration changes with `python3 -I release.py deploy < active.json`. Containers also restart automatically after daemon restart unless intentionally stopped. Check `curl -fsS http://127.0.0.1:8085/api/version`, `/api/health` and the sidebar. Adjust the port to match runtime configuration. Never delete production volumes as a deployment step.

## Maintenance backlog

- DEP-01 — Review cross-spawn 7.1.1 separately.
- DEP-02 — Review Qdrant's Undici dependency update.
- OPS-01 — Extend readiness response validation.

- AND-01 — Define explicit backup and device-transfer exclusions for WebView session data. Recheck keyboard insets and navigation when replacing the deprecated Android window API. No backup leak was observed.
- Review the development provider proxy header allowlist separately. Cookie stripping alone does not classify arbitrary client headers.
- Exercise pairing and legacy conversation access on a representative upgrade fixture before rollout. Keep physical-device and private-network acceptance separate.
- MOB-08 (v0.0.2) — Evaluate advanced landscape and very-short-height layouts with magnification. Confirm picker height, focus and navigation on real devices.

## Private pilot vector storage

The pilot runs the reviewed production Compose definition with a distinct project name and digest pins. Keep the official release pointer unchanged. Use the same project name and both external environment files on every update. The second file is root-only and contains COMPOSE_PROFILES=vectors and a server-generated QDRANT_API_KEY. Never print the rendered configuration. Qdrant v1.20.2 uses the project network and named vectors volume with no published ports.

Before enabling vectors, stop the pilot during a maintenance window and verify an offline backup of its application volume and configuration. Before later updates also back up the vector volume while stopped. Retain a matching pair of snapshots. Restart the previous containers if the backup fails.

After selecting the OpenAI embedding assignment, initialize missing collections from inside the backend container using the existing adapter. Set MODEL to the assigned embedding model name in the invoking shell. Do not change the dimensions of an existing collection.

```sh
docker exec -i general-project-pilot-backend-1 node --input-type=module - "$MODEL" <<'JS'
import { QdrantVectorStore } from "./backend/knowledge-vector-store.mjs";
import { selectModel, collectionForEmbedding } from "./backend/knowledge-embeddings.mjs";
const profile = selectModel(process.argv[2]);
if (profile.provider !== "openai") throw Error("Expected an OpenAI embedding profile");
const store = QdrantVectorStore.configured();
for (const strategy of ["Fixed Size", "Structure-based"]) {
  const info = await store.collection(collectionForEmbedding(strategy, profile), profile, true);
  console.log(strategy, info.status, profile.dimensions);
}
JS
```

Check that anonymous collection requests are denied. Verify the embedding provider through Knowledge Base before confirming a scoped index estimate. Test vector, hybrid and lexical questions with explicit document selection. Require a cited answer for supported facts and insufficient evidence for unsupported ones. Verify point counts after recreating only Qdrant and keep the synthetic documents available for acceptance.

For a compatible image rollback, restore only the previous digest pins and recreate the two application containers with the same project, both environment files and existing volumes. Never remove volumes. If schema compatibility is uncertain, stop and plan a separate restore into fresh volumes before replacing any data.
