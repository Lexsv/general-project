# Day 34 · Reliability and cost controls

Open **Reports → Day 34 → Reliability & Cost Controls** for the [matched measurements](reliability-cost.html). This standalone report uses the [Day 30 contracts and routes](../day30/model-routing.html) and the [Day 33 monitoring conventions](../day33/README.md). It contains no live API requests.

## Acceptance and integration

The owner approved the Day 34 interface for integration after visual acceptance. Independent QA covered the focused offline checks listed below. The owner review and the local browser smoke test do not establish independent live QA or production acceptance.

The isolated local demonstration used a simulated provider with zero external spend. One profile reached 30 requests and received a daily-limit denial on request 31. A separate profile remained available for recording. The paired browser opened the Day 34 report, monitoring metrics, filtered error logs, saved incident analysis and infrastructure context. Simulated analysis does not validate model quality. The report measurements remain separate from the local demonstration data.

## Local demonstration

Set the following optional backend environment variables before starting the existing application. Both Compose files pass these values to the backend. Blank disables a limit. Zero enforces it. The backend rejects malformed limits at startup.

| Setting | Example | Meaning |
| --- | --- | --- |
| `DAY34_DAILY_USD` | `0.05` | Daily API cost admission allowance for this SQLite database, in USD |
| `DAY34_USER_REQUESTS` | `2` | Daily logical requests per server-resolved profile |

For a zero-spend demonstration use `DAY34_DAILY_USD=0 DAY34_USER_REQUESTS=2` on a disposable local database. Select an installed local Ollama model in the existing API Configurator. Submit two turns from the same profile, then try a third from another session on that profile. The third must show the profile limit. A different profile has its own allowance. A priced cloud request is refused under the zero-dollar cap. Do not use a production database for tests. To disable the demonstration, clear both variables and restart the backend. Existing records remain in SQLite. Enable controls before the start of the observation day because earlier ungoverned work is not backfilled.

## Accounting boundaries

- A short SQLite write transaction inserts one logical request for the UTC day and reserves each physical attempt separately. Existing synchronous retrieval guards use a nested savepoint. The outer commit determines durability in that path. No transaction waits on a provider. The user key is a saved profile, not an authenticated individual.
- Chat, memory and the instruction detector share the turn ID. The scheduler has a service bucket. Unprofiled requests use General. Browser-generated Questions fallbacks are distinct HTTP submissions and can consume separate General slots. The offline harness instead uses one server-owned task scope. New browser submissions do not offer exactly-once delivery.
- When either limit is enabled, the server admits at most four concurrent model calls per application process. Overflow returns immediately. Local embedding discovery probes are bounded but do not consume user slots. A saved Day 33 analysis POST uses a request slot without another inference. Reading a report or log detail is free. Existing embedding reuse avoids provider calls. There is no general answer cache.
- The monetary check sums settled costs and unsettled reservations in integer nanodollars. It uses serialized text input plus overhead, existing price tiers and bounded output, including reasoning. The existing Manager reply allowance supplies an omitted internal cap. Raw saved requests need an explicit cap. Unknown prices, unsupported paid paths such as cloud embeddings, and unbounded generation are refused under a USD limit. Browser cloud adapters require server-mediated execution when limits are enabled.
- Final supported receipts replace the reservation exactly once. Reported and catalog-derived costs have separate labels. Timeout, crash or insufficient receipt evidence leaves the admission exposure on its original day. A late receipt can settle an outstanding ticket. No automatic reconciliation worker or external billing reconciliation is provided. A reported overrun consumes future headroom. Local Ollama has zero marginal API charge only. Rates, model aliases and token estimation make this an admission budget rather than an invoice guarantee.
- HTTP and stream failures carry a safe reason. Daily denials include the next midnight UTC. Busy and unpriced requests are terminal. A provider's explicit 401, 402 or 403 stops retries and fallback even through a gateway failure. Existing retry deadlines remain in place. Day 33 traces and SQLite admission records have different purposes. Use the latter to count reservations, not a UI activity total.

## Evidence · 17 December 2026

The measured baseline was Hybrid with Terra first. The comparison was Budget with Luna first and service admission enabled. Both used the same router, task fixtures and synthetic prices. This compares configurations, not two deployed builds. The fixtures report 96 input and 12 output tokens per successful attempt, no cached tokens, and unknown usage on failures. The table in the application preserves all 18 timing blocks. Wall times vary. Comparing the arms cannot isolate the latency of the new policy.

The manual native Ollama smoke used all six allowed calls sequentially. No live calls remain in this test allowance. The shorter instruction reduced input by 111 tokens. Each response stopped at the 128-token Thinking ceiling. No response passed the output contract. The model endpoint, raw responses and reasoning were excluded. No paid request was made.

### Reproduction

The following commands ran with the existing frozen Node 24 build image, source directories mounted read-only, disposable SQLite fixtures and Docker networking disabled. Tests used native loopback HTTP. The remote smoke was a separate host invocation using an operator-supplied private origin. Do not rerun it without a fresh allowance.

```sh
node scripts/day34-benchmark.mjs
node --test --test-reporter=spec --test-concurrency=1 backend/daily-admission.node-test.mjs backend/week4-execution.node-test.mjs backend/ollama-provider.node-test.mjs backend/ollama-execution.node-test.mjs backend/execution-stream.node-test.mjs backend/turn-usage.node-test.mjs backend/context-profile*.node-test.mjs backend/session-personalization.node-test.mjs backend/knowledge-index-integration.mjs tests/monitoring.node-test.mjs backend/conversational-rag.node-test.mjs backend/knowledge-approval-retrieval.node-test.mjs tests/mobile-access.node-test.mjs
./node_modules/.bin/vitest run --maxWorkers=1 --no-file-parallelism web/experiment-budget.test.ts web/experiment-routing.test.ts web/model-router.test.ts web/request-cost.test.ts web/token-billing.test.ts web/request-token-limit.test.ts web/provider-routing.test.ts web/provider-receipts.test.ts web/token-meter.test.ts web/routing-settings.test.tsx web/context-compaction.test.ts web/history-trimming.test.ts web/ollama.test.tsx web/monitoring-page.test.tsx web/batch-tasks.test.tsx web/server-time-context.test.ts web/providers.test.tsx web/provider-stream.test.ts
./node_modules/.bin/tsc --noEmit
./node_modules/.bin/vite build
node infrastructure/build-backend.mjs
```

| Check | Result |
| --- | --- |
| Selected backend and integration suites | 395 passed, 0 failed, 0 skipped or cancelled |
| Selected frontend and shared suites | 250 passed in 18 files, 0 failed or skipped |
| TypeScript, web build, backend packaging | Passed. Vite emitted existing module directive and bundle-size warnings. The report asset and backend policy were present. |
| Development and production Compose | Both validated with dummy release digests, no environment file and no service changes |
| Independent QA | Passed focused offline checks including profile isolation, default and configured caps, HTTP and streaming errors, mobile history retention, catalog and Console verification |
| Independent focused code review | No remaining blocker in reviewed scope after corrections |

The 645 selected checks exclude overlapping reruns and independent QA. This is a focused regression baseline. Full repository testing, browser visual acceptance, paid invoice verification and VPS deployment were outside this run.
