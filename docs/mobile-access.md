# Pairing desktop and Android clients

The previous server checked Host and Origin but had no client identity. Any client able to send allowed requests could reach administration, including explicit saved-key reveal. Private networking is still required. The backend now also requires a paired session before dispatching business requests. No identity is derived from network membership, headers, URL, screen size or browser storage.

## First use

Start the backend first. Use a private, interactive server terminal with the same database and runtime configuration as the backend. For Compose, prefix the commands with `docker compose exec backend`. For customized local paths, use the same environment as the server. Do not log, screen-share or paste codes into chat. Use a separate browser profile for each role.

1. Run `node backend/access.mjs ADMIN` and enter its single-use code at the desktop root. Never enter this code on mobile.
2. Configure saved providers, the Chat manager and Playground experts on desktop. Review each proposed agent's prompt, parameters, provider and model. Never put credentials or private instructions in prompts. Approve only agents whose instructions and responses can safely be disclosed to mobile.
3. Run `node backend/access.mjs list` to display active, included default-workspace experts and their configuration hashes. Run `node backend/access.mjs MOBILE <approval-id> ...` with selected hashes, or omit IDs to allow Chat without Playground dispatch. Changed expert definitions no longer match. Revoke outstanding grants if retiring a configuration permanently.
4. Configure the trusted private HTTPS origin in Android. It opens `/mobile`. Enter the MOBILE code. Start or select a Chat, or choose an approved Playground expert and send a test prompt. Stop cancels the current stream. Check history before retrying an interrupted message.
5. Run `node backend/access.mjs revoke` to invalidate **all** sessions and unused codes after a lost device or permission change. Clear site data and reload to pair again. Revocation cannot retract content already delivered or undo upstream operations.

A 256-bit random code expires after five minutes. Atomic consumption checks the requested role. A separate random HttpOnly session cookie expires after seven days. SQLite holds hashes, roles, approvals and expiration in client_access. PROD requires HTTPS and uses a Secure host-only cookie. ADMIN uses SameSite Lax for the OAuth callback and MOBILE uses Strict. Use STAGE only on trusted loopback systems. Cookies are shared across ports on a host. The operator, database, serving origin and authorized desktop remain trusted.

## Access matrix

| Operation | Unpaired | MOBILE | ADMIN |
| --- | --- | --- | --- |
| Public web assets, basic health, version and current role | Yes | Yes | Yes |
| Exchange matching unexpired code | Yes | No | No |
| Restricted mobile catalog, Chat and Playground | No | Yes | No |
| Desktop history, profiles, configuration, provider keys, agents, MCP, knowledge management | No | No | Existing desktop policy |
| Tool execution, nested agent operations and durable tasks | No | No | Existing confirmations and policy |

All mobile devices belong to the same owner and share mobile-created General conversations. The mobile_chats table records the last committed mobile history boundary. Both catalog and message queries enforce the boundary. Any subsequent desktop message (including a question blocked by an invariant), tool call or tool result removes that conversation from mobile access. Only an authorized mobile block receives a server-generated mobile-blocked event ID and advances the cursor in the same transaction as its audit record. Older blocked rows lack trustworthy origin, even if a later mobile reply advanced the cursor past them. Conversations containing these ambiguous rows remain available on desktop only. No historical records are rewritten or deleted. Existing desktop sessions are never imported. The restricted view returns titles, IDs and user/assistant text. Chat reuses the manager, provider, memory checks, streaming and persistence. Tools are withheld and unsolicited calls rejected. Mobile Playground is an interactive single-expert trial using the existing request builders and saved transport. Results stay in component memory. Batch management, evaluator configuration, retrieval administration and knowledge Q&A are desktop-only.

The shared SSE writer rechecks the session and conversation or agent approval immediately before writing each protected frame, including queued responses and final results. An additional check every 250 ms during idle periods requests cancellation even when no provider frames arrive. On authorization loss the server aborts the execution signal, drops unsent protected frames and terminates with the existing cancelled event if connected. A mobile Chat commit rechecks authorization inside its SQLite transaction. Already dispatched bytes, committed turns and provider charges cannot be recalled. Chat retains known usage in its existing internal meter ledger. Playground has no durable trial history. No protected usage is sent after revocation.

Desktop startup loads saved-key availability. Explicit authorized reveal is a separate request. The server resolves saved credentials via the existing Keychain or private file store and applies provider response redaction. No vault configuration, MCP credentials, provider error payload, tool arguments or full experiment workspace are part of mobile DTOs. The development provider proxy strips cookies. Users must still avoid typing secrets into messages, agent names, prompts or titles. Text redaction cannot classify arbitrary confidential content.

Android isolates the new WebView profile, blocks third-party cookies and DOM storage and limits resources to the configured origin and application paths. This is defense in depth. Public APK contents and static scripts are not an authorization mechanism. The owner supplies the hostname at runtime. Clear application data to remove old profiles on a previously unrestricted installation.

## Offline checks

Run `node --test tests/mobile-access.node-test.mjs` for real HTTP boundary checks with synthetic provider responses. After `pnpm build`, use an existing Playwright installation with Chrome and run:

```sh
node --input-type=module -e "import { chromium } from 'playwright'; import { verifyMobile } from './tests/mobile-browser.mjs'; await verifyMobile(chromium)"
```

Set GP_EVIDENCE to a private output directory for synthetic screenshots. Android UI Automator separately exercises the shell against loopback fixtures. Neither test requires production access.

## Mobile recovery and accessibility

Chat creates a conversation on first submission. Tap the conversation title to switch or use the plus button to start a new one. Only the selected conversation's draft and confirmed transcript are shown. Drafts are held in React memory and disappear on reload, process death, changing server or observed loss of authorization. Android Back dismisses the keyboard or the open sheet first.

After Stop or uncertain delivery, use **Check conversation**. The client fetches authorized history without resending. A matching new user message clears the draft. Otherwise review the transcript before choosing to send again. This is reconciliation by message content and history position, not server-side request deduplication. A delayed commit or identical concurrent submission from another paired device can make confirmation ambiguous. Playground keeps a single approved agent's last confirmed result in memory during a failed attempt. Switching agents resets it.

Use **Retry connection** for a temporary outage. Verify a certificate error with the server owner. There is no TLS override. A previously paired workspace that observes a lost session clears its contents and offers a new pairing code entry. A fresh launch without a session shows initial pairing. The Android shell provides only a one-way IME visibility hint for layout. Credentials and drafts never cross that interface.

The browser check above also exercises independent drafts, failed restoration, lost delivery before and after commitment, cancellation, pending pairing, revocation, agent selection, streaming follow, focus return, long titles and wide Markdown at 360, 390 and 430 CSS px with 100% and 200% text. Its simulated failures are distinct from the real mobile HTTP authorization suite. Use a disposable emulator and synthetic data for device acceptance.
