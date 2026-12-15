# General Project

This standalone project is based on the reviewed General Project export from AI Challenge. Run all commands from this directory. The application uses one pnpm lockfile for the React/MUI frontend, Node HTTP backend and shared TypeScript modules.

| Directory | Contents |
| --- | --- |
| web | Vite entry point, interface, browser state and colocated Vitest tests |
| backend | Native Node ESM services, SQLite persistence, provider and MCP transports, integration tests |
| shared | Common contracts, provider registry, routing dependencies, validation and accounting |
| mobile | [Android WebView client and emulator QA](mobile/README.md) |
| infrastructure | Local container entry points, Dockerfile, backend packaging and optional vector service |
| tests | Cross-component checks including backend version and origin protection |
| docs | Built-in static reports and evaluation fixtures |
| examples | Synthetic ingestion and task samples |
| scripts | Browser checks and maintenance utilities |

## Local startup

Use Node.js 24.12+ with native TypeScript support and pnpm 10.28.2 or compatible. The native saved-key implementation uses macOS Keychain and Swift. Install MuPDF's `mutool` for text PDF ingestion. The container backend uses its own private data volume.

```sh
pnpm install --frozen-lockfile
pnpm server
```

In another terminal here run `pnpm dev`. Open http://127.0.0.1:5185/ and check http://127.0.0.1:3021/api/health. The Vite proxy forwards API requests to the loopback backend. Stop each process with Ctrl+C. Use a fresh browser profile if another installation has used the same browser origin.

Pair desktop and mobile clients using the [server-side pairing guide](docs/mobile-access.md). Start with `node backend/access.mjs ADMIN` in a private backend terminal. Android opens the restricted Chat and Playground interface.

SQLite, uploaded originals, backups and logs default to the local ignored `data/` directory. Optional `D21_DATA_DIR` and `D21_DATABASE_PATH` point to an existing absolute directory and file respectively. Existing environment names, model identifiers, browser setting keys and database contracts are retained. Start with fresh data and a separate Keychain namespace. No prior database or cloud key is required to open the app.

Copy `.env.example` to a private `.env` for optional backend settings. Keep provider credentials in **Providers → Settings**. Configure Ollama with `OLLAMA_BASE_URL` and separately installed models. For MCP, register the intended server and permissions in **Plugins → MCP Servers**. OAuth, TLS and policy overrides depend on that server. Scheduled tasks require the backend to remain running.

For local vector retrieval, set a private random `QDRANT_API_KEY` and use the template's Qdrant URL. Run `docker compose -f infrastructure/qdrant.yml --env-file .env up -d` and restart the backend. Use **AI Configuration** to select compatible embeddings for indexing and retrieval. Lexical retrieval can run without Qdrant.

For the containerized application, use `docker compose up --build` and open http://127.0.0.1:8085/. To include vectors use `docker compose -f docker-compose.yml -f infrastructure/qdrant.yml up --build` with a private Qdrant key. Containers use the service hostname for Qdrant. For Ollama running on the host set `OLLAMA_BASE_URL=http://host.docker.internal:11434` where supported. Application data and vectors use separate project-scoped volumes.

## Component versions and builds

Each component follows Semantic Versioning 2.0.0 (MAJOR.MINOR.PATCH). Change only the affected VERSION file manually. Web, backend and Android start at 0.0.1 with independent VERSION files.

- `pnpm build:web` runs TypeScript checks and builds `dist/web`. Vite injects `web/VERSION` into the bundle. Rebuild or restart Vite after changing it.
- `pnpm build:backend` packages the native modules and `backend/VERSION` in `dist/api` and verifies module loading. Node reads the version at process startup. Restart the backend after changing it. The Docker runtime copies these modules into its application root. Keep persistent data outside build output.
- `pnpm build` builds both. A GET to `/api/version` returns `{"version":"0.0.1","environment":"STAGE"}` for the initial local backend. The sidebar shows F for the web build and B for the running backend. It refreshes on startup, focus and reconnection and retries after unavailable responses.

## Release management

See [the release and recovery guide](docs/releases.md) for local verification, image publication and private deployment. The sidebar compares the UI server environment with the API environment and displays the two independent component versions. STAGE is the default. Production must use the release controller. No active release is shipped with the initial setup.

## Verification

```sh
pnpm typecheck
pnpm test --maxWorkers=2
pnpm test:server
pnpm build
```

The default tests use isolated fixtures. Two opt-in Qdrant mutation tests require a dedicated disposable instance. Keep live provider smoke checks separate. The optional MCP browser check runs with `CHROME_BIN` set to an installed Chromium executable and `node scripts/mcp-catalog-browser.mjs` after building. For routing UI checks run `pnpm exec vite preview --port 5198 --strictPort`, then `node scripts/routing-ui-smoke.cjs` and repeat with `--mobile`. Set `PLAYWRIGHT_MODULE` to an existing Playwright installation when needed.

## Maintenance and license

- **SSE-01** is covered by the frontend disconnect regression in `tests/proxy.node-test.mjs`. See [Android lifecycle behavior](mobile/README.md).
- **Dependency maintenance** is a separate work item. Review advisories and validate updates against the full test suite before changing the lockfile.

General Project is distributed under the [MIT License](LICENSE). Third-party dependencies retain their respective licenses.
