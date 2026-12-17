# Application architecture

[Project overview](../README.md) · [System diagram](diagrams/system-architecture.svg) · [Deployment](deployment.md)

## One workspace, two clients

The browser and Android load the same web build. Desktop exposes the administration surface. The Kotlin shell loads the mobile entry point and restricts navigation to the configured origin and permitted paths. The [manifest](../mobile/android/app/src/main/AndroidManifest.xml) requests Internet access, disables cleartext traffic and opts out of backup. The [Android build](../mobile/android/app/build.gradle.kts) targets and compiles against API 37 with a minimum of API 33.

The [HTTP entry point](../backend/sessions.mjs) routes requests within a single Node process. The [session API client](../shared/week3-session-api.ts) and [stream client](../shared/execution-stream-client.ts) illustrate how TypeScript contracts connect the UI to the server. Clients do not get database connections.

| Boundary | Decision |
| --- | --- |
| Network | The frontend proxy checks Host and Origin. The private HTTPS origin is explicitly configured. |
| Identity | [Pairing](../backend/access.mjs) exchanges a single-use, role-bound grant for an expiring HttpOnly session. SQLite stores digests. Production cookies require HTTPS. |
| Authority | The backend dispatches [mobile operations](../backend/mobile-routes.mjs) separately. Administrative routes require an ADMIN session. An agent approval binds to the reviewed configuration. |
| Disclosure | Mobile receives selected conversation fields. Desktop audit records, blocked desktop submissions, tool arguments and evaluation details stay outside mobile replay. Treat titles, prompts and answers as shared content. |
| Credentials | Desktop initialization reports saved-key availability. Explicit reveal is privileged. The backend resolves saved credentials for mobile inference. Application access never follows from the APK or network address alone. |

See the [access matrix](mobile-access.md) for expiry, revocation and the saved-history projection in the working tree. The deployed pilot revision predates that projection.

## A turn through the system

1. The user selects a conversation. History, profile settings and context policies determine which prior messages, compressed context and key facts are available for the next turn.
2. The backend checks access. For an approved mobile trial it rechecks the selected agent definition. A desktop tool grant cannot be reused by continuing a conversation on Android.
3. The [provider registry](../shared/active-providers.json) defines the supported adapters. The pilot uses OpenAI. OpenCode Console and local Ollama depend on separate configuration. Desktop experiment [routing](../shared/model-router.ts) can evaluate deterministic answers, switch to a fallback or rank eligible candidates against the remaining budget.
4. The [stream writer](../backend/execution-stream.mjs) emits SSE frames. Mobile authorization is checked before protected output and again before Chat persistence. A disconnect signals cancellation. Stop cannot undo completed tool operations or guarantee that an upstream provider stops billing.
5. Desktop can inspect a [tool journal](../backend/session-tool-journal.mjs). An agent can pass an earlier result into a subsequent call. MCP tools remain subject to [execution policy](../backend/mcp-execution-policy.mjs) and applicable confirmations. Mobile trials run without tool dispatch.

## From documents to citations

The backend extracts text and splits documents into chunks. Approval controls eligibility. Lexical retrieval uses SQLite. For vector retrieval, the embedding service encodes chunks and queries using compatible settings and searches Qdrant. Hybrid retrieval uses [reciprocal rank fusion](../backend/knowledge-rrf.mjs) so lexical and vector scores do not need to share a scale.

[Conversational RAG](../backend/conversational-rag.mjs) supplies evidence to answer generation. [Citation handling](../backend/knowledge-citations.mjs) associates references with retrieved sources. A valid reference alone cannot establish that every generated claim is true. Test both known answers and questions the documents cannot answer.

## Verification scope

The [independent security assessment](security-assurance.md) records the conditional verdict and accepted limitations for this milestone.

| Evidence | What it establishes |
| --- | --- |
| Pilot QA on server revision `bb31aca` | Desktop-to-Android Chat continuity, approved mobile trials, streaming and Stop. Two synthetic documents exercised OpenAI embeddings, Qdrant retrieval, citations and insufficient-evidence handling. |
| Desktop tool QA | A tax calculation fed a currency conversion. The journal showed both calls. Missing input prompted clarification and an invalid rate produced a reported failure. A desktop confirmation check does not establish coverage for every AI-initiated write. |
| Independent review and automated regression | [Authorization tests](../tests/mobile-access.node-test.mjs) cover restricted replay and in-flight access loss. [Proxy tests](../tests/proxy.node-test.mjs) cover disconnection. Review conclusions apply to the tested revision. |
| Android | Android 16 ARM64 emulator coverage includes the signed client. Session-expiry crash AND-02 remains under investigation. Other OS versions and physical devices need separate acceptance. |

## Local setup

Start with the [development commands](../README.md#local-development). The Vite proxy uses the loopback backend on port 3021. Check `/api/health` and `/api/version`. Use a fresh browser profile when switching installations on the same host. Stop local processes with Ctrl+C.

- Keep optional settings in a private local environment file using the repository template. SQLite, uploads, backups and logs default to the ignored `data/` directory. Use `D21_DATA_DIR` and `D21_DATABASE_PATH` for isolated absolute locations. Keep state outside build output.
- The native macOS key store needs Swift and Keychain. Use a separate namespace. Configure providers in **Providers → Settings**. Ollama needs a running service, installed models and a reachable `OLLAMA_BASE_URL`. Configure MCP under **Plugins → MCP Servers**. Scheduled tasks require a running backend.
- Text PDF extraction uses MuPDF’s `mutool`. For local vectors configure a private random Qdrant key and the URL from the template. Run `docker compose -f infrastructure/qdrant.yml --env-file .env up -d`, restart the backend and select compatible embeddings under **AI Configuration**. Use a dedicated disposable instance for opt-in mutation tests.
- For containerized development, run `docker compose up --build` and open `http://localhost:8085/`. With the local key configured, use `docker compose -f docker-compose.yml -f infrastructure/qdrant.yml up --build` for vectors. The containers use service DNS. Where supported, host Ollama is reachable using `host.docker.internal`.
- Web builds go to `dist/web`, server packages to `dist/api`. Vite embeds the canonical product version at build time. Packaging validates the component mirrors against the [release contract](cd-01.md). Node reads its version on startup. Run [mobile browser checks](mobile-access.md#offline-checks) after building. Run `node scripts/routing-ui-smoke.cjs` with and without `--mobile`. The script starts its own loopback preview on an available port. Add `--keep-screenshots` outside CI to retain diagnostic images in the printed temporary directory. Set `PLAYWRIGHT_MODULE` if needed. The MCP catalog check uses `node scripts/mcp-catalog-browser.mjs` with `CHROME_BIN` pointing to Chromium.
