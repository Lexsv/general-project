# Local verification and private deployment

**STAGE** is local. Run the development commands in the README or use Docker Compose with your private project environment. **PROD** is the single remote installation. Its Compose project, configuration and volumes are separate. Neither is a public application. Do not expose either to a shared LAN.

## Build once

Use a clean, trusted checkout with Docker Engine 28+ (Compose v2.24+ and Buildx), AMD64 execution or emulation, Git, Bash, curl, Python 3.9+, Node 24.12+, pnpm, Gitleaks and sufficient disk. Run `pnpm verify`. No registry write or deployment occurs. The gate uses a frozen install, typecheck, Vitest, serial Node tests with a temporary loopback Qdrant, deployment tests, actionlint, Compose validation and Gitleaks. It builds two linux/amd64 targets from `git archive HEAD`. It checks the same two image IDs in STAGE and then smoke-tests them locally using disposable data, checks versions and restart policies, replaces the containers and checks persistence. Only disposable verification volumes are removed.

Trivy reads local Docker archives without mounting the Docker socket. Review ignored `.release/web.json` and `.release/backend.json` privately. Both images must report nonempty Alpine OS package inventories. The backend must also report Node.js packages (lang-pkgs/node-pkg). Zero vulnerabilities is valid only with these inventories. Missing or malformed inventories, failed scans, identity mismatches, secrets and critical findings block publication. Review other vulnerability findings and their applicability before approving publication. Each run of the verification script invalidates the previous receipt before checking Git. After successful scans, cleanup and the final clean-source check, it atomically installs a new receipt binding HEAD, Docker IDs, config digests and ordered uncompressed layer identities. A failed run requires another complete verification. Protect this directory like other local build evidence. It is not a cryptographic attestation. Never accept supplied receipts from external contributors. Do not run two gates concurrently in one checkout.

## Publish and activate (separate owner operations)

1. Choose component versions in `web/VERSION` and `backend/VERSION` before committing the source. Keep MAJOR.MINOR.PATCH. Choose a new release directory, write its CHANGELOG, then verify the clean committed source. No automatic increment occurs.
2. Only after approval, authenticate Docker to GHCR outside the repository using a package writer account. Run `pnpm publish:images 0.0.1` for the first release. This never builds. Each tag has the form `<component-version>-<source-sha>` so a new backend build does not require a new frontend version. Existing tags must point to the same image config. The command pushes independent component version tags and checks the registry manifests against the BuildKit config digests from the local Trivy scans. The controller validates manifest schema and media types, descriptor sizes, SHA256 digests and layer counts. It checks the raw manifest again by digest and pulls the pinned artifact. Compression can change the registry layer digests, but the image configuration and ordered uncompressed filesystem identities must match the verified local image. Any failure stops manifest generation. A partial push is not an activation.
3. Review and commit the generated manifest. Set `releases/current.yml` to `{"release":"0.0.1"}` to activate it in the subsequent release commit. Preserve historical manifests. The source SHA is the earlier build commit and must remain an ancestor of main. Preserve that SHA through merge. Squashing it away invalidates selection.
4. A push changing the pointer or active manifest on main runs CD. A draft or null selection cannot deploy. Manual runs on main can select an existing verified release, blank for current. A manual deployment does not move the Git pointer. For a persistent rollback, update the pointer. Check SQLite migrations and vector/index compatibility first. Take an owner-controlled offline backup before changing versions. Earlier binaries may require restoring compatible data. There is no automatic data rollback.

The YAML files use JSON syntax for standard-library parsing. A ready manifest has `status=verified`, `release`, full build commit `source`, `configVersion=1`, `platform=linux/amd64`, and `web` and `backend` objects with independent `version`, exact GHCR repository `image` and immutable registry `digest` (sha256 plus 64 lowercase hex digits). The draft contains no invented digests. Treat main review and GHCR write access as production trust boundaries. Require review of workflow, release and controller changes. Restrict package writes to the owner. Never authorize a deployment on the strength of a status string alone.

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
- SSE-01 — Retain the existing streaming cancellation follow-up.
