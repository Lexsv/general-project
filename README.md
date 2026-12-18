# General Project

## Project Overview

General Project is an educational AI engineering platform built around a single private workspace. A desktop user can configure an assistant, ask a question against approved documents and continue the conversation on Android. Both clients use the same Node.js backend, which decides what each paired client can read and execute.

**Status — v0.0.1 private pilot.** Web, backend and Android share one [product version](VERSION) and report their actual build versions separately. The pilot is running separately from the official release process. [MIT license](LICENSE).

## Core Features

- **Chat** streams answers, retains conversation context and shares a filtered history across paired devices.
- **Playground** runs agent experiments. Desktop supports saved runs, evaluation and model routing. Android supports trials with approved agents.
- **Tools** let an assistant use one operation’s result as the next operation’s input. Desktop execution records make those steps inspectable.
- **Knowledge base** turns reviewed document chunks into searchable evidence for answers with source citations.

## System Architecture

![General Project system architecture showing both clients, private ingress, the Compose services, storage and outbound inference](docs/diagrams/system-architecture.svg)

The frontend serves React and proxies API requests and streams. The backend is a modular monolith. It owns session checks, inference orchestration and persistence. SQLite runs inside the backend process. Qdrant is a separate service.

[Full-size SVG](docs/diagrams/system-architecture.svg) · [Request paths and data boundaries](docs/architecture.md) · [Editable diagram](docs/diagrams/system-architecture.mmd)

## Technology Stack

| Layer | Implementation |
| --- | --- |
| Web | React 19, TypeScript, Material UI 7, Vite 7 |
| API | Node.js 24, native HTTP, ES modules, Server-Sent Events (SSE) |
| Android | Kotlin, Android WebView, Gradle Kotlin DSL |
| AI | OpenAI Responses API, OpenCode Console and Ollama adapters, Model Context Protocol (MCP) |
| Retrieval | SQLite, Qdrant REST client, OpenAI embeddings in the pilot |
| Delivery | Docker Compose, GitHub Actions, GitHub Container Registry (GHCR), Tailscale |

## Monorepo Structure

| Path | Responsibility |
| --- | --- |
| [web/](web/) | React views, browser state and colocated tests |
| [backend/](backend/) | HTTP routes, storage, provider transports, tool policies and retrieval |
| [shared/](shared/) | TypeScript contracts, API clients, stream events, routing and accounting |
| [mobile/](mobile/) | Android shell, device tests and signing tools |
| [infrastructure/](infrastructure/) | Container builds, frontend proxy, verification and release controller |
| [releases/](releases/) · [workflows](.github/workflows/) | Release selection, deployment and Android signing |
| [tests/](tests/) · [scripts/](scripts/) | Cross-component tests and browser checks |
| [docs/](docs/) · [examples/](examples/) | Engineering guides, evaluation reports and synthetic samples |

## Web Application

Desktop is the administration interface. A paired administrator manages providers, agents, MCP permissions and documents, inspects tool activity and compares experiment results. The sidebar reports the frontend build version and the running backend version and environment from `GET /api/version`.

### Day 35 — Challenge complete!

Hover over the pixel fox at the bottom of the web sidebar or focus it with Tab. Choose **GO!** for the Grand Finale or **PLAY** to smash the interface with a cartoon hammer. Escape restores the workspace.

For a quieter cameo, turn on **Animated Actions** above the session list in **Labs → Chat → Conversations**. The fox walks out of its burrow to paint new chats and demolish confirmed deletions. The switch defaults to off. See the [Day 35 guide](docs/day35/README.md) for controls, accessibility and browser checks.

## Android Application

A Kotlin shell loads the restricted React interface at `/mobile` from an owner-configured HTTPS origin. **Chat** and **Playground** are its only tabs. The shell handles navigation, keyboard insets and connection recovery. The server keeps the conversation history and resolves provider credentials.

The app requires Android 13 or later. Emulator testing concentrates on Android 16. See the [Android guide](mobile/README.md) and [pairing and access matrix](docs/mobile-access.md).

## AI Engineering Architecture

- **Context** combines conversation history with configured strategies such as sliding windows, compaction and key facts.
- **Agents and tools** use structured calls, execution policies and tool journals. Mobile access to a conversation does not inherit desktop tool permissions.
- **Retrieval-augmented generation (RAG)** combines lexical search and vector similarity through reciprocal rank fusion in hybrid mode. Citation checks link answers to retrieved chunks.
- **Experiment routing** supports Manual selection, Hybrid fallback and Budget selection by estimated request cost. The router tracks spend in integer nanodollars. Estimates cannot guarantee a provider invoice limit.

## Infrastructure Architecture

The pilot runs on one Ubuntu Linux VPS at Contabo. MagicDNS resolves the private name. Tailscale Serve terminates HTTPS and forwards traffic to the loopback frontend. Docker Engine runs the Compose services with separate application and vector volumes. The pilot uses OpenAI for inference and embeddings.

Private ingress reduces public exposure. The backend still authenticates clients and authorizes each operation. Tailscale Funnel is disabled.

## CI/CD Pipeline

**Current implementation.** Server images are built and verified locally. The deployment workflow consumes digest-pinned images. [CD-02](docs/cd-02.md) adds read-only PR checks, a shared publication ledger and separate retained APKs for protected signing and device acceptance. Hosted verification of this transition is pending. The pilot exercised image publication. The signing workflow produced the official Android artifact. End-to-end automatic deployment and recovery remain unverified.

**Target workflow.** Owner approval would be the last human decision. The diagram shows the planned integration branch, automatic merge, coordinated delivery and rollback. The APK path ends at distribution.

![Target GitFlow and CI/CD pipeline with separate container and Android paths and a proposed rollback branch](docs/diagrams/cicd-pipeline.svg)

[Full-size SVG](docs/diagrams/cicd-pipeline.svg) · [Current gates and target pipeline](docs/deployment.md) · [Editable diagram](docs/diagrams/cicd-pipeline.mmd)

## Release and Deployment Strategy

The [CD-01 release contract](docs/cd-01.md) defines version selection, candidate identity, evidence and the proposed branch transition. Automated promotion and rollback remain planned.

**Build Once, Deploy Many.** Track the source commit separately from the later manifest commit. Promote the tested image digests and the exact verified APK. A rebuild requires new verification. The [official pointer](releases/current.yml) is unset and the [v0.0.1 manifest](releases/0.0.1/manifest.yml) is a draft.

## Security Architecture

Single-use pairing establishes a server-issued session. **ADMIN** can manage the workspace. **MOBILE** receives restricted message projections and can run only approved Playground configurations. The backend rechecks authorization during streams. Saved-key reveal requires an explicit administrative request. The APK contains no provider configuration for the pilot.

## Testing and Quality Assurance

Vitest covers frontend and shared logic. Node tests exercise HTTP boundaries, persistence, cancellation, tools and retrieval. Playwright checks browser interactions. Android verification includes JVM tests, lint, emulator scenarios, payload comparison and signing certificate checks. Docker verification includes image scans, health probes and data persistence across container replacement.

[Verification scope and evidence](docs/architecture.md#verification-scope) · [APK signing](docs/android-release-signing.md)

## Local Development

Use Node.js 24.12+ and pnpm 10.28.2. Run these commands from the repository root.

```sh
pnpm install --frozen-lockfile
pnpm server
```

In a second terminal, run `pnpm dev` and open `http://localhost:5185/`. Follow the [pairing guide](docs/mobile-access.md) in a private backend terminal. No cloud key is needed to open the interface.

```sh
pnpm typecheck
pnpm test --maxWorkers=2
pnpm test:server
pnpm build
```

[Local storage, optional services and browser tests](docs/architecture.md#local-setup)

## Deployment Overview

Local development uses **STAGE**. **PROD** uses separate runtime settings and persistent data. The [deployment overview](docs/deployment.md) explains the pilot and official paths. The [release runbook](docs/releases.md) covers prerequisites, verification, promotion and recovery.

## Known Limitations

- The MVP assumes one trusted owner. Paired clients share workspace conversations.
- Android trials are transient. Mobile access to saved desktop experiments is pending pilot verification.
- The intermittent WebView crash during session expiry (AND-02) remains open. Physical-device coverage and full VPS reboot recovery are unverified.
- Publication and activation still require operator actions. Recovery is manual.

## Roadmap

First validate Android recovery and saved history, then exercise the complete protected release path and test rollback with compatible data. A dedicated staging environment and [future deployment options](docs/deployment.md#future-options) are outside the current pilot.
