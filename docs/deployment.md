# Delivery and recovery

[Project overview](../README.md) · [Release runbook](releases.md) · [Android signing](android-release-signing.md)

## Running pilot

The private pilot uses a single Ubuntu 24.04 AMD64 VPS on Contabo. The recorded frontend and backend image revision is `bb31aca3548879c52b3b306aa58b55d81f538c87`. This is historical pilot evidence. The repository cannot attest to live host state.

MagicDNS supplies private name resolution. Tailscale Serve terminates HTTPS on the host and forwards to a loopback listener. No public application listener or Funnel is required. Restricting network reachability keeps the administration UI off the public internet. Pairing and role checks remain mandatory inside the network.

The [production Compose definition](../infrastructure/compose.prod.yml) runs two non-root Node containers in a shared network namespace. The backend service owns the loopback port mapping used by the frontend listener. The [frontend proxy](../infrastructure/frontend.mjs) reaches the backend over internal loopback. Neither the raw API nor Qdrant is published to client devices.

The application volume holds SQLite and application files. The pilot enables the optional vectors profile with a separate persistent Qdrant volume. Runtime settings and secrets are supplied outside Git. The pilot exercised container replacement. Restart policies alone do not demonstrate recovery after a full host reboot.

## Current release controls

| Stage | Current mechanism and evidence |
| --- | --- |
| Source review | Protected main and pull requests were used for the reviewed application. Owner acceptance and independent review are separate from any automatic merge rule. |
| Server verification | [Local verification](../infrastructure/verify.sh) uses a frozen install, regression tests, image builds from committed source, smoke tests, Gitleaks and Trivy. The official local gate also needs Android evidence. The pilot used separate server verification and GHCR images. |
| Registry | Manual and CI publication require an exclusive [ledger claim](cd-02.md#trusted-writer-sequence). The [controller](../infrastructure/release.py) checks the verification evidence, registry manifest, configuration and ordered uncompressed layers. Promotion uses immutable digests. A tag alone is insufficient. |
| Android | The [Android workflow](../.github/workflows/android-release.yml) accepts protected `android-v*` tags from main history, including manual runs on eligible tags. [CD-02](cd-02.md) requires the original CI artifact and checksum on a fresh signing runner. Hosted validation is pending. The protected release environment gates signing. The job checks the payload, signer count and certificate pin before artifact upload. |
| Distribution | Signing succeeded for Android v0.0.1. Actions artifacts have visibility and retention limits. A separate verified asset handoff for the official manifest still requires authorization. Signing alone does not activate a release. |
| Server delivery | The [deployment workflow](../.github/workflows/deploy.yml) handles relevant manifest or pointer changes on main and manual selection on main. It checks registry references, joins Tailscale under the protected PROD environment and passes only server fields through restricted SSH. The full main-to-host path remains unverified. |

### Activation and recovery

The operator selects one [product version](cd-01.md#product-version), approves image publication and reviews the manifest in a later commit. Its build revision must remain in main history. The [selection file](../releases/current.yml) is currently null. The private pilot does not satisfy the official three-component gate.

The host controller pulls by digest, checks labels, runs Compose without rebuilding, then checks the frontend, health endpoint, component versions and environment. Only a healthy result updates the active record. A failure may leave changed containers running. The last success record alone cannot identify the running binaries.

Recovery today requires an operator. Retain the last healthy manifest, images and offline backup. Check schema and vector compatibility before redeploying that version. A manual selection does not update the Git pointer. Restore compatible data separately if necessary. Volumes must survive container replacement.

## Target workflow

[Pipeline diagram](diagrams/cicd-pipeline.svg) · [Editable source](diagrams/cicd-pipeline.mmd)

Feature branches would integrate into `develop` before a versioned release candidate enters automated testing and independent review. The owner’s approval on the main pull request would be the last human decision. Required checks would gate automatic merge. The merge into `main` would trigger GitHub Actions to promote the verified artifacts and deploy the pinned images to the existing VPS using Docker Compose.

Bind tested artifacts to the reviewed revision. Preserve that revision through merge and reject changed inputs. Verify the exact signed APK and pinned images before distribution. Any rebuild starts a new verification cycle. The APK goes to a versioned artifact, never to the server as a deployment dependency.

The target controller would activate after successful checks or automatically restore the last healthy version and verify recovery. **The deployment job must still fail if rollback succeeds.** Backward-compatible database migrations and a tested recovery path are prerequisites. Automatic rollback, automatic merge and removal of current manual gates are pending work.

## Future options

A dedicated remote staging environment would extend today’s local STAGE setup. Multiple instances would require a storage and concurrency review before adding load balancing, rolling or blue-green deployments, canaries or progressive delivery. Kubernetes or another orchestrator, deployment notifications such as Slack and advanced observability are optional future work.

## Private pilot update

The private server pilot uses the existing Deploy approved release workflow. Its manual pilot input is the full current protected main SHA, with release empty. Only the repository owner may request it. The normal versioned release path and its ledger, signing and distribution gates remain separate. Pilot output cannot be selected as an official manifest.

Before dispatch, check the three protected PR jobs, both private package permissions, existing pilot mounts, previous image pins and the recovery plan. The administrator installs the matching reviewed release.py next to the existing compose.prod.yml and writes that one authorized SHA to a root-owned pilot.sha there. The restricted SSH command is unchanged. Never accept an environment path, registry URL or Compose override from a caller.

The hosted builder checks package visibility, builds both AMD64 targets, runs the existing verification and smoke tests, and requires clean package reports. It publishes source-specific pilot tags and verifies exact registry manifests, configurations and layers. The separate PROD job passes only validated digest pins over the existing private transport.

The host uses general-project-pilot with its original pilot, vectors and images environment files. Only backend and frontend are replaced. Existing environment files, volumes and Qdrant remain in place. Check pilot-active.json against the running image references after the update. Use the recorded digest pins for future restarts. A bare Compose recreation can restore the original images file. For rollback, use the same project, Compose definition and all three original environment files, explicitly pin the last compatible digests and recreate the two application services only. Verify both health probes and versions. This is a manual image rollback. Recovery of prior data requires an independent backup. Remove the one-revision authorization after the maintenance window.
